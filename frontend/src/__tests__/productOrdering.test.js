import {describe, expect, it} from 'vitest';
import {groupOrderedProducts} from '../domain/productOrdering.js';
import {groupProductSubcategories, productCategoryPath} from '../domain/productCategories.js';

describe('product selector order', () => {
    const labels = {basic: 'Basic', storm_attributes: 'Storm Attributes', instability: 'Instability', fire_weather: 'Fire Weather', misc: 'Miscellaneous'};
    it('keeps category order fixed across input ordering and missing categories', () => {
        const entries = Object.keys(labels).map(group => [group, {group, label: group}]);
        expect(groupOrderedProducts(entries.slice().reverse(), labels).map(([group]) => group)).toEqual(Object.keys(labels));
        expect(groupOrderedProducts([entries[3], entries[1]], labels).map(([group]) => group)).toEqual(['storm_attributes', 'fire_weather']);
    });

    it('sorts ordinary labels naturally without legacy ensemble badges', () => {
        const entries = ['[MX] Wind 100', 'Wind 20', '[MN] Wind 5'].map(label => [label, {label, group: 'basic'}]);
        expect(groupOrderedProducts(entries, labels)[0][1].map(([key]) => key)).toEqual(['[MN] Wind 5', 'Wind 20', '[MX] Wind 100']);
    });

    it('sorts unknown categories deterministically after known categories and defaults to misc', () => {
        const entries = [['z', {group: 'z'}], ['default', {}], ['a', {group: 'a'}], ['basic', {group: 'basic'}]];
        expect(groupOrderedProducts(entries, labels).map(([group]) => group)).toEqual(['basic', 'misc', 'a', 'z']);
    });

    it('uses numeric metadata and stable tie breakers without changing the input', () => {
        const entries = [['last', {sort_key: ['UH', 24, 0]}], ['b', {label: 'B', sort_key: ['UH', 4, 0]}],
            ['a', {label: 'A', sort_key: ['UH', 4, 0]}], ['prob', {sort_key: ['UH', 4, 2]}]];
        expect(groupOrderedProducts(entries, labels)[0][1].map(([key]) => key)).toEqual(['a', 'b', 'prob', 'last']);
        expect(entries[0][0]).toBe('last');
    });

    it('groups storm types in menu order while retaining product order and every entry', () => {
        const entries = [['hail', {subgroup: 'hail'}], ['uh4', {subgroup: 'updraft_helicity'}],
            ['refl', {subgroup: 'reflectivity'}], ['uh24', {subgroup: 'updraft_helicity'}],
            ['unknown', {subgroup: 'new_type'}], ['legacy', {}]];
        const groups = groupProductSubcategories('storm_attributes', entries);
        expect(groups.map(([key]) => key)).toEqual(['reflectivity', 'updraft_helicity', 'hail', 'other']);
        expect(groups.flatMap(([, products]) => products.map(([key]) => key)))
            .toEqual(['refl', 'uh4', 'uh24', 'hail', 'unknown', 'legacy']);
        expect(productCategoryPath({group: 'storm_attributes', subgroup: 'updraft_helicity'}))
            .toEqual(['storm_attributes', 'storm_attributes/updraft_helicity']);
    });

    it('keeps categories without storm types flat, including tropical cyclone tracks', () => {
        const entries = [['tracks', {group: 'storm_attributes'}]];
        expect(groupProductSubcategories('storm_attributes', entries)).toEqual([[null, entries]]);
        expect(groupProductSubcategories('basic', entries)).toEqual([[null, entries]]);
    });
});
