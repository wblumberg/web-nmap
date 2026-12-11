import {listTrackOptions} from '../../services/api/catalogClient.js';

const fields = [['family', 'Model family'], ['basin', 'Basin'], ['storm_uid', 'Storm'],
    ['role', 'Member type'], ['model', 'Model / member']];

/** Filter the observed combinations, so controls never invent missing members. */
export function trackChoices(inventory, selected, field) {
    const parents = fields.slice(0, fields.findIndex(([key]) => key === field));
    const rows = (inventory?.tracks || []).filter(row => parents.every(([key]) =>
        !selected[key] || row[key] === selected[key]));
    const labels = field === 'storm_uid' ? inventory?.storms : field === 'family' ? inventory?.families
        : field === 'model' ? inventory?.models : [];
    return [...new Set(rows.map(row => row[field]).filter(Boolean))].sort().map(id => ({
        id, label: labels?.find(value => value.id === id)?.label || id,
    }));
}

export function createCycloneTrackFilters(container, {sourceId, defaults = {}, selected = {}, onChange}) {
    let inventory = null, generation = 0, currentCycle = null, ready = false;
    const values = Object.fromEntries(fields.map(([key]) => [key, selected[key] || '']));
    const root = document.createElement('div');
    root.className = 'ds-track-filters';
    root.setAttribute('aria-label', 'Cyclone track filters');
    const controls = new Map();
    const status = document.createElement('div');
    status.setAttribute('role', 'status');
    for (const [key, labelText] of fields) {
        const label = document.createElement('label');
        label.textContent = labelText + ' ';
        const select = document.createElement('select');
        select.id = `ds-track-${key}`;
        select.setAttribute('aria-label', labelText);
        label.htmlFor = select.id;
        label.appendChild(select);
        root.appendChild(label);
        controls.set(key, select);
        select.onchange = () => {
            values[key] = select.value;
            if (key === 'family') {values.model = ''; values.storm_uid = ''; values.role = ''; values.basin = '';}
            if (key === 'basin') values.storm_uid = '';
            if (key !== 'model') values.model = '';
            render();
            onChange?.();
        };
    }
    root.appendChild(status);
    container.appendChild(root);

    function render() {
        for (const [key, select] of controls) {
            const choices = trackChoices(inventory, {...values, ...defaults}, key);
            if (ready && values[key] && !choices.some(option => option.id === values[key])) values[key] = '';
            select.replaceChildren();
            const all = document.createElement('option');
            all.value = ''; all.textContent = 'All'; select.appendChild(all);
            for (const choice of choices) {
                const option = document.createElement('option');
                option.value = choice.id;
                option.textContent = key === 'model' ? `${choice.id} · ${choice.label}` : choice.label;
                select.appendChild(option);
            }
            select.value = defaults[key] || values[key] || '';
            select.disabled = !ready || !!defaults[key];
        }
    }

    return {
        get ready() {return ready && inventory?.tracks?.length > 0;},
        get params() {return Object.fromEntries(fields.map(([key]) => [key, defaults[key] || values[key]])
            .filter(([, value]) => value));},
        async setCycle(cycle, {refresh = false} = {}) {
            if (!cycle || (!refresh && currentCycle === cycle.getTime())) return;
            currentCycle = cycle.getTime();
            const token = ++generation;
            ready = false; render(); onChange?.();
            status.textContent = 'Loading available storms and members…';
            try {
                const key = cycle.toISOString().replace(/[-:T]/g, '').slice(0, 10);
                const result = await listTrackOptions(sourceId, key, {queryParams: defaults});
                if (token !== generation) return;
                inventory = result;
                ready = true;
                render();
                status.textContent = result.tracks?.length ? '' : 'No matching tracks in this cycle.';
            } catch (error) {
                if (token !== generation) return;
                currentCycle = null;
                status.textContent = 'Track filters unavailable. Select the cycle again to retry.';
            }
            onChange?.();
        },
        destroy() {generation++; root.remove();},
    };
}
