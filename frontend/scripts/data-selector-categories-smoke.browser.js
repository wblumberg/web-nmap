import {DataSelector} from '../src/views/panels/dataSelector.js';
import {setState} from '../src/app/store.js';
import {PRODUCT_SUITES} from '../src/domain/dataProducts/productIndex.js';

const report = window.smokeReport = {done: false, checks: []};
function check(condition, message) {
    if (!condition) throw Error(message);
    report.checks.push(message);
}
const header = group => [...document.querySelectorAll('.ds-prod-group-header')]
    .find(element => element.dataset.group === group)?.querySelector('button');
const expanded = group => header(group)?.getAttribute('aria-expanded') === 'true';
const click = selector => document.querySelector(selector).click();
const search = value => {
    const input = document.querySelector('#ds-search');
    input.value = value;
    input.dispatchEvent(new Event('input'));
};
const reopen = presel => {click('#ds-close'); DataSelector.open(() => {}, presel);};
try {
    const sources = ['DYNAMICAL_HRRR', 'DYNAMICAL_RRFS', 'SPC_REFS', 'HREF', 'HRRR', 'ATCF_TRACKS'].map(source_id => ({
        source_id, source_type: source_id === 'SPC_REFS' || source_id === 'HREF' ? 'MODEL_ENS' : 'MODEL_DET',
        label: source_id,
        variable_map: Object.fromEntries(Object.values(PRODUCT_SUITES)
            .filter(product => product.available_for?.includes(source_id))
            .flatMap(product => (product.data_keys || []).map(key => [key, key]))),
    }));
    setState({sources, catalogStatus: 'ready'});
    DataSelector.init();
    const current = {id: 'DYNAMICAL_HRRR', productKey: 'dynamical_suite_max_min_updraft_helicity_2_5km'};
    DataSelector.open(() => {}, current);
    check(header('storm_attributes') && !document.querySelector('.ds-prod-item'), 'All categories start collapsed, even with an initial product');
    check([...document.querySelectorAll('.ds-prod-group-toggle')].every(button => button.getAttribute('aria-expanded') === 'false'), 'Initial aria state is collapsed');
    header('storm_attributes').click();
    const types = ['reflectivity', 'updraft_helicity', 'updraft_speed', 'downdraft_speed', 'surface_winds', 'hail'];
    check(types.every(type => header(`storm_attributes/${type}`)), 'HRRR exposes all six available storm types');
    check(!document.querySelector('.ds-prod-item'), 'Storm subcategories also start collapsed');
    header('storm_attributes/updraft_helicity').click();
    check(document.querySelector(`[data-key="${current.productKey}"]`), 'Opening a subtype reveals its products');
    check(document.activeElement === header('storm_attributes/updraft_helicity'), 'Toggling retains keyboard focus');
    header('basic').click();
    reopen(current);
    check(expanded('basic') && expanded('storm_attributes/updraft_helicity'), 'Reopening retains previously opened categories');
    click('#ds-collapse-all');
    check(!document.querySelector('.ds-prod-item') && !expanded('storm_attributes'), 'Collapse All closes the entire hierarchy');
    header('storm_attributes').click();
    check(types.every(type => !expanded(`storm_attributes/${type}`)), 'Collapse All also closes hidden subcategories');
    reopen(current);
    check(document.querySelector(`.ds-prod-item.selected[data-key="${current.productKey}"]`), 'Reopening reveals the current product through both category levels');
    check(!expanded('basic') && !expanded('storm_attributes/hail'), 'Reopening keeps unrelated closed categories closed');
    click('#ds-expand-all');
    const hrrrCount = document.querySelectorAll('.ds-prod-item').length;
    check(hrrrCount > 20 && types.every(type => expanded(`storm_attributes/${type}`)), 'Expand All opens parents and all subcategories');
    click('#ds-collapse-all');
    search('hail');
    check(document.querySelector('[data-key="dynamical_suite_maximum_hail_diameter_surface"]'), 'Search reveals products inside closed subcategories');
    click('#ds-search-clear');
    check(!document.querySelector('.ds-prod-item'), 'Clearing search restores the previous collapsed browsing state');
    reopen({id: 'SPC_REFS', productKey: 'spc_refs_uh_4h_max'});
    check(document.querySelector('.ds-prod-item.selected[data-key="spc_refs_uh_4h_max"]'), 'REFS reopens the current UH product');
    check(!header('storm_attributes/hail') && !header('storm_attributes/downdraft_speed'), 'REFS omits unavailable types');
    header('storm_attributes/surface_winds').click();
    check(document.querySelector('[data-key="spc_refs_wind_4h_max"]'), 'REFS surface winds appear under Surface Winds');
    reopen({id: 'DYNAMICAL_RRFS', productKey: 'dynamical_suite_maximum_downward_velocity'});
    check(document.querySelector('.ds-prod-item.selected[data-key="dynamical_suite_maximum_downward_velocity"]'), 'RRFS reopens the current downdraft product');
    reopen({id: 'HREF', productKey: 'href_pb_cref40'});
    check(document.querySelector('.ds-prod-item.selected[data-key="href_pb_cref40"]'), 'HREF reflectivity uses the same subtype hierarchy');
    reopen({id: 'HRRR', productKey: '1km_refl_and_uh'});
    check(document.querySelector('.ds-prod-item.selected[data-key="1km_refl_and_uh"]'), 'Legacy HRRR combined reflectivity/UH remains accessible');
    reopen({id: 'ATCF_TRACKS', productKey: 'atcf_tracks_best'});
    check(!document.querySelector('.ds-prod-subgroup-header') && document.querySelector('.ds-prod-item.selected'), 'Tropical cyclone tracks retain their flat Storm Attributes category');
    // Leave REFS visible for inspection.
    reopen({id: 'SPC_REFS', productKey: 'spc_refs_uh_4h_max'});
    report.hrrrCount = hrrrCount;
} catch (error) {
    report.error = error.stack;
} finally {
    report.done = true;
}
