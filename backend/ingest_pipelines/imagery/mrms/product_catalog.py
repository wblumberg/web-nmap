"""Regenerate the shared MRMS frontend catalog and LDM pqact rule."""
from backend.weather_definitions.mrms import PRODUCTS, PRECIP_FLAGS, generate

if __name__ == '__main__':
    generate()
