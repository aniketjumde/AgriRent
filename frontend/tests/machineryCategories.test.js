import test from 'node:test';
import assert from 'node:assert/strict';
import { MACHINERY_CATEGORIES, canonicalMachineryCategory, machineryCategoryMatches } from '../src/utils/machineryCategories.js';

test('exposes all canonical equipment categories', () => {
  assert.deepEqual(MACHINERY_CATEGORIES, [
    'Tractor', 'Harvester', 'Rotavator', 'Seeder', 'Sprayer',
    'Crop Protection Equipment', 'Other Agricultural Machinery'
  ]);
});

test('normalizes category aliases consistently for filters and skills', () => {
  assert.equal(canonicalMachineryCategory('Seed-Drill'), 'Seeder');
  assert.equal(canonicalMachineryCategory('combine harvester'), 'Harvester');
  assert.equal(canonicalMachineryCategory('crop protection'), 'Crop Protection Equipment');
  assert.equal(machineryCategoryMatches('Mouldboard plough', 'Other Agricultural Machinery'), true);
  assert.equal(machineryCategoryMatches('Sprayer', 'Harvester'), false);
  assert.equal(canonicalMachineryCategory('unknown machine'), '');
});
