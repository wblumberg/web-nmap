#!/usr/bin/env python3
"""
Fix rendering of extracted AWIPS II font glyphs.

The AWIPS plotModels font glyphs are mostly open line drawings. The initial
extractor wrote their path data as ordinary SVG filled paths. SVG fills open
subpaths by implicitly closing them, which produces the blocky, jagged shapes
seen in the first catalog.

This script changes those font glyphs to stroked line art while keeping the
MarkerSymbols "Filled ..." glyphs filled. It also adds a little viewBox padding
for the stroke so edges are not clipped.

Run from the repository root:
    python scripts/fix_awips2_symbol_rendering.py

By default it updates SVGs in frontend/public/icons/awips2 in place.
Use --dry-run to report changes without writing files.
"""

from __future__ import annotations

import argparse
import json
import xml.etree.ElementTree as ET
from pathlib import Path


DEFAULT_SYMBOL_DIR = Path("frontend/public/icons/awips2")
SVG_NS = "http://www.w3.org/2000/svg"
ET.register_namespace("", SVG_NS)


def tag_name(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def is_filled_marker(record: dict) -> bool:
    source = str(record.get("source", ""))
    name = str(record.get("name", ""))
    return source == "MarkerSymbols.svg" and name.lower().startswith("filled ")


def padded_viewbox(root: ET.Element, padding: float) -> None:
    raw = root.get("viewBox")
    if not raw:
        return
    values = [float(v) for v in raw.replace(",", " ").split()]
    if len(values) != 4:
        return
    x, y, width, height = values
    root.set(
        "viewBox",
        " ".join(f"{v:g}" for v in (
            x - padding, y - padding,
            width + 2 * padding, height + 2 * padding
        ))
    )


def fix_svg(path: Path, filled: bool, stroke_width: float,
            padding: float, dry_run: bool) -> bool:
    tree = ET.parse(path)
    root = tree.getroot()
    changed = False

    # Keep the existing coordinate transform and path data. Only change the
    # paint model: font glyphs are line art, while filled marker glyphs are
    # closed silhouettes.
    for element in root.iter():
        if tag_name(element.tag) != "path":
            continue

        if filled:
            desired = {
                "fill": "currentColor",
                "stroke": "none",
            }
        else:
            desired = {
                "fill": "none",
                "stroke": "currentColor",
                "stroke-width": f"{stroke_width:g}",
                "stroke-linecap": "round",
                "stroke-linejoin": "round",
            }

        for key, value in desired.items():
            if element.get(key) != value:
                element.set(key, value)
                changed = True

    if not filled and padding > 0:
        old = root.get("viewBox")
        padded_viewbox(root, padding)
        changed = changed or (root.get("viewBox") != old)

    if changed and not dry_run:
        tree.write(path, encoding="UTF-8", xml_declaration=True)

    return changed


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol-dir", type=Path, default=DEFAULT_SYMBOL_DIR)
    parser.add_argument("--manifest", type=Path, default=None)
    parser.add_argument("--stroke-width", type=float, default=0.65,
                        help="Stroke width in glyph coordinate units (default: 0.65)")
    parser.add_argument("--padding", type=float, default=0.5,
                        help="Extra viewBox padding in glyph units (default: 0.5)")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    symbol_dir = args.symbol_dir.resolve()
    manifest_path = args.manifest or (symbol_dir / "manifest.json")

    if not manifest_path.is_file():
        parser.error(f"Manifest not found: {manifest_path}")

    records = json.loads(manifest_path.read_text(encoding="utf-8"))
    if not isinstance(records, list):
        parser.error("Expected manifest.json to contain a list of symbol records.")

    changed = 0
    missing = 0
    for record in records:
        filename = record.get("filename")
        if not filename:
            continue

        svg_path = (symbol_dir / filename).resolve()
        try:
            svg_path.relative_to(symbol_dir)
        except ValueError:
            print(f"Skipping path outside symbol directory: {filename}")
            continue

        if not svg_path.is_file():
            missing += 1
            continue

        filled = is_filled_marker(record)
        if fix_svg(svg_path, filled, args.stroke_width, args.padding, args.dry_run):
            changed += 1

    action = "Would update" if args.dry_run else "Updated"
    print(f"{action} {changed} SVG files; {missing} manifest files were missing.")
    print("Filled MarkerSymbols are kept filled; other glyphs are rendered as stroked line art.")
    if args.dry_run:
        print("No files were changed.")


if __name__ == "__main__":
    main()

