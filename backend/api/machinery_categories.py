"""Canonical machinery categories and safe legacy/category-name aliases."""
import re

from .models import Equipment


CANONICAL_MACHINERY_CATEGORIES = tuple(value for value, _label in Equipment.CATEGORY_CHOICES)


def _category_key(value):
    return ' '.join(re.sub(r'[^a-z0-9]+', ' ', value.casefold()).split())


_CATEGORY_NAMES = {_category_key(category): category for category in CANONICAL_MACHINERY_CATEGORIES}
_CATEGORY_ALIASES = {
    'combine': 'Harvester',
    'combine harvester': 'Harvester',
    'rotary tiller': 'Rotavator',
    'rotary cultivator': 'Rotavator',
    'rototiller': 'Rotavator',
    'seed drill': 'Seeder',
    'seed planter': 'Seeder',
    'crop sprayer': 'Sprayer',
    'pesticide sprayer': 'Sprayer',
    'crop protection': 'Crop Protection Equipment',
    'pesticide applicator': 'Crop Protection Equipment',
    'cultivator': 'Other Agricultural Machinery',
    'plough': 'Other Agricultural Machinery',
    'plow': 'Other Agricultural Machinery',
    'mouldboard plough': 'Other Agricultural Machinery',
    'mouldboard plow': 'Other Agricultural Machinery',
}


_CATEGORY_LOOKUP = {
    **_CATEGORY_NAMES,
    **{_category_key(alias): canonical for alias, canonical in _CATEGORY_ALIASES.items()},
}


def canonical_machinery_category(value):
    """Return the canonical category for a known name/alias, otherwise ``None``."""
    if not isinstance(value, str) or not value.strip():
        return None
    return _CATEGORY_LOOKUP.get(_category_key(value))
