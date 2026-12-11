"""Shared identities for server-extracted model contour products."""
SOURCES = frozenset({'DYNAMICAL_GEFS050', 'DYNAMICAL_GFS', 'DYNAMICAL_IFS_ENS'})
PRODUCTS = {'height_500hpa': {
    'field': 'geopotential_height_500hpa', 'units': 'm', 'pressure_hpa': 500,
    'levels': [5880, 5760, 5520], 'input': '_contour_height_500hpa',
}}


def capabilities(source_id):
    return {key: {k: v for k, v in spec.items() if k not in ('field', 'input')}
            for key, spec in PRODUCTS.items()} if source_id in SOURCES else {}


def validate_product(source_id, product_id):
    if product_id not in capabilities(source_id):
        raise ValueError('Stored contour product is not supported by this model')
    return PRODUCTS[product_id]
