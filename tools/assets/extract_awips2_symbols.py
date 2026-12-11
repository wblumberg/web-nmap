
#!/usr/bin/env python3
"""
Extract SVG font glyphs from AWIPS2 and convert them into
individual SVG images for use in Web-NMAP.

Source:
https://github.com/Unidata/awips2

The AWIPS2 commit is pinned so that the output is reproducible.

Requirements:
    conda env update -f environments/python/assets.yaml
"""

from __future__ import annotations

import argparse
import json
import re
import xml.etree.ElementTree as ET

from pathlib import Path
from urllib.parse import quote
import requests

from svgpathtools import parse_path


# ---------------------------------------------------------
# Configuration
# ---------------------------------------------------------

REPOSITORY = "Unidata/awips2"

COMMIT = "1e42c52f0387bc6dd651eafd57a7874959b691fc"

BASE_PATH = (
    "cave/com.raytheon.viz.pointdata/"
    "localization/plotModels"
)

SYMBOL_FILES = [
    "WxSymbols.svg",
    "WxSymbolText.svg",
    "Standard.svg",
    "SpecialSymbols.svg",
    "LargeSpecialSymbols.svg",
    "WindSymbols.svg",
    "MarkerSymbols.svg",
]

RAW_URL = (
    f"https://raw.githubusercontent.com/"
    f"{REPOSITORY}/{COMMIT}/"
)

OUTPUT_DIR = Path("frontend/public/icons/awips2")

PADDING = 1.0


# ---------------------------------------------------------
# Utilities
# ---------------------------------------------------------

def safe_name(value: str) -> str:
    """Convert a glyph identifier into a filesystem-safe name."""

    value = re.sub(r"[^a-zA-Z0-9_-]+", "_", value)
    return value.strip("_") or "unnamed"


def local_name(tag: str) -> str:
    """Remove an XML namespace from a tag."""

    return tag.split("}")[-1]


def get_glyph_paths(glyph):
    """
    Extract paths from a glyph.

    AWIPS2 uses both:
        <glyph d="..."/>
    and:
        <glyph>
            <path d="..."/>
        </glyph>
    """

    paths = []

    # Some glyphs have their path directly on the glyph.
    if glyph.get("d"):
        paths.append({
            "d": glyph.get("d"),
            "attributes": glyph.attrib,
        })

    # Other glyphs contain child path elements.
    for element in glyph.iter():
        if element is glyph:
            continue

        if local_name(element.tag) == "path":
            if element.get("d"):
                paths.append({
                    "d": element.get("d"),
                    "attributes": element.attrib,
                })

    return paths


def calculate_bounds(paths):
    """Calculate the combined geometric bounding box."""

    bounds = []

    for item in paths:
        path = parse_path(item["d"])

        if not path:
            continue

        xmin, xmax, ymin, ymax = path.bbox()

        bounds.append((xmin, xmax, ymin, ymax))

    if not bounds:
        return None

    xmin = min(b[0] for b in bounds)
    xmax = max(b[1] for b in bounds)
    ymin = min(b[2] for b in bounds)
    ymax = max(b[3] for b in bounds)

    return xmin, xmax, ymin, ymax


# ---------------------------------------------------------
# Download source SVG
# ---------------------------------------------------------

def download_svg(filename: str, session):
    """Download an AWIPS2 SVG font file."""

    url = (
        RAW_URL
        + BASE_PATH
        + "/"
        + quote(filename)
    )

    response = session.get(url, timeout=30)
    response.raise_for_status()

    return ET.fromstring(response.content)


# ---------------------------------------------------------
# Extract glyphs
# ---------------------------------------------------------

def extract_glyphs(filename: str, root, output_dir: Path):

    glyphs = [
        element
        for element in root.iter()
        if local_name(element.tag) == "glyph"
    ]

    results = []

    print(f"\n{filename}: {len(glyphs)} glyphs")

    for glyph in glyphs:

        glyph_name = glyph.get("glyph-name")
        unicode_value = glyph.get("unicode")

        if not glyph_name:
            glyph_name = unicode_value or "unnamed"

        paths = get_glyph_paths(glyph)

        if not paths:
            continue

        bounds = calculate_bounds(paths)

        if bounds is None:
            continue

        xmin, xmax, ymin, ymax = bounds

        width = max(xmax - xmin, 0.1)
        height = max(ymax - ymin, 0.1)

        # SVG has a downward-positive Y axis.
        view_x = xmin - PADDING
        view_y = -ymax - PADDING

        view_width = width + 2 * PADDING
        view_height = height + 2 * PADDING

        source_name = Path(filename).stem

        output_name = (
            f"{safe_name(source_name)}_"
            f"{safe_name(glyph_name)}.svg"
        )

        # Avoid collisions between glyphs with duplicate names.
        output_path = output_dir / output_name

        if output_path.exists():
            output_name = (
                f"{safe_name(source_name)}_"
                f"{safe_name(glyph_name)}_"
                f"{safe_name(str(unicode_value))}.svg"
            )
            output_path = output_dir / output_name

        # Preserve glyph and child path styling.
        path_elements = []

        for item in paths:

            attributes = item["attributes"]

            style = []

            for key in (
                "fill",
                "stroke",
                "stroke-width",
                "fill-opacity",
                "stroke-opacity",
                "stroke-linecap",
                "stroke-linejoin",
            ):
                if key in attributes:
                    style.append(
                        f"{key}:{attributes[key]}"
                    )

            style_string = ";".join(style)

            path_elements.append(
                f'<path d="{item["d"]}"'
                + (
                    f' style="{style_string}"'
                    if style_string else ""
                )
                + "/>"
            )

        svg = f'''<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg"
     viewBox="{view_x} {view_y} {view_width} {view_height}">
    <g transform="scale(1,-1)">
        {"".join(path_elements)}
    </g>
</svg>
'''

        output_path.write_text(svg, encoding="utf-8")

        results.append({
            "source": filename,
            "name": glyph_name,
            "unicode": unicode_value,
            "filename": output_name,
            "viewBox": [
                view_x,
                view_y,
                view_width,
                view_height,
            ],
        })

    return results


# ---------------------------------------------------------
# Main
# ---------------------------------------------------------

def main():

    parser = argparse.ArgumentParser()

    parser.add_argument(
        "--output",
        type=Path,
        default=OUTPUT_DIR,
    )

    parser.add_argument(
        "--files",
        nargs="*",
        default=SYMBOL_FILES,
    )

    args = parser.parse_args()

    args.output.mkdir(parents=True, exist_ok=True)

    session = requests.Session()
    session.headers.update({
        "User-Agent": "Web-NMAP-AWIPS2-Symbol-Extractor"
    })

    manifest = []

    for filename in args.files:

        print(f"Downloading {filename}...")

        try:
            root = download_svg(filename, session)

            results = extract_glyphs(
                filename,
                root,
                args.output,
            )

            manifest.extend(results)

            print(f"  Extracted {len(results)} glyphs")

        except Exception as exc:
            print(f"  ERROR: {exc}")

    manifest_path = args.output / "manifest.json"

    manifest_path.write_text(
        json.dumps(manifest, indent=2),
        encoding="utf-8",
    )

    print("\nExtraction complete.")
    print(f"Total glyphs: {len(manifest)}")
    print(f"Output directory: {args.output}")
    print(f"Manifest: {manifest_path}")


if __name__ == "__main__":
    main()

