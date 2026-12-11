export const MACHINERY_CATEGORIES = [
  'Tractor',
  'Harvester',
  'Rotavator',
  'Seeder',
  'Sprayer',
  'Crop Protection Equipment',
  'Other Agricultural Machinery'
];

const categoryKey = value => String(value || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const categoryAliases = new Map([
  ...MACHINERY_CATEGORIES.map(category => [categoryKey(category), category]),
  ['combine', 'Harvester'],
  ['combine harvester', 'Harvester'],
  ['rotary tiller', 'Rotavator'],
  ['rotary cultivator', 'Rotavator'],
  ['rototiller', 'Rotavator'],
  ['seed drill', 'Seeder'],
  ['seed planter', 'Seeder'],
  ['crop sprayer', 'Sprayer'],
  ['pesticide sprayer', 'Sprayer'],
  ['crop protection', 'Crop Protection Equipment'],
  ['pesticide applicator', 'Crop Protection Equipment'],
  ['cultivator', 'Other Agricultural Machinery'],
  ['plough', 'Other Agricultural Machinery'],
  ['plow', 'Other Agricultural Machinery'],
  ['mouldboard plough', 'Other Agricultural Machinery'],
  ['mouldboard plow', 'Other Agricultural Machinery']
]);

export const canonicalMachineryCategory = value => categoryAliases.get(categoryKey(value)) || '';

export const machineryCategoryMatches = (actual, requested) => {
  const expected = canonicalMachineryCategory(requested);
  return Boolean(expected && canonicalMachineryCategory(actual) === expected);
};
