#!/usr/bin/env python3
"""
Build a searchable, standalone HTML catalog of extracted AWIPS II SVG symbols.

Run from the repository root:
    python scripts/build_awips2_symbol_catalog.py

By default this reads:
    frontend/public/icons/awips2/manifest.json

and writes:
    frontend/public/icons/awips2/index.html

The SVG files stay as separate files; the catalog references them with relative
<img> paths, so the whole directory can be served by the Web-NMAP frontend.
"""

from __future__ import annotations

import argparse
import html
import json
from pathlib import Path
from typing import Any


DEFAULT_SYMBOL_DIR = Path("frontend/public/icons/awips2")


def load_manifest(path: Path) -> list[dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))

    if isinstance(data, list):
        records = data
    elif isinstance(data, dict):
        # Accommodate common manifest wrappers.
        records = next(
            (data[key] for key in ("symbols", "glyphs", "icons", "items")
             if isinstance(data.get(key), list)),
            None,
        )
        if records is None:
            # A mapping keyed by filename is also a reasonable manifest shape.
            records = []
            for key, value in data.items():
                if isinstance(value, dict):
                    item = dict(value)
                    item.setdefault("filename", key)
                    records.append(item)
    else:
        raise ValueError("The manifest must contain a JSON list or object.")

    return [record for record in records if isinstance(record, dict)]


def first(record: dict[str, Any], *keys: str, default: str = "") -> str:
    for key in keys:
        value = record.get(key)
        if value is not None and str(value).strip():
            return str(value)
    return default


def build_cards(symbol_dir: Path, manifest_path: Path | None) -> list[str]:
    records: list[dict[str, Any]] = []

    if manifest_path and manifest_path.exists():
        records = load_manifest(manifest_path)

    # If the manifest is missing or incomplete, include any SVGs not listed.
    known = {
        first(r, "filename", "file", "svg", "path")
        for r in records
    }
    known.discard("")

    for svg_path in sorted(symbol_dir.glob("*.svg")):
        if svg_path.name not in known:
            records.append({
                "filename": svg_path.name,
                "source": svg_path.name.rsplit("_", 1)[0],
                "glyph_name": svg_path.stem,
                "unicode": "",
            })

    cards: list[str] = []
    for record in records:
        filename = first(record, "filename", "file", "svg", "path")
        if not filename:
            continue

        # Keep manifest paths relative to the symbol directory and reject
        # paths that escape it.
        candidate = (symbol_dir / filename).resolve()
        try:
            relative_src = candidate.relative_to(symbol_dir.resolve()).as_posix()
        except ValueError:
            continue
        if not candidate.is_file() or candidate.suffix.lower() != ".svg":
            continue

        source = first(record, "source", "source_file", "font", "font_file", default="Unknown source")
        glyph = first(record, "glyph_name", "glyphName", "name", default=Path(filename).stem)
        code = first(record, "unicode", "codepoint", "code", "char_code")
        if code and code.isdigit():
            code_display = f"U+{int(code):04X}  ·  decimal {code}"
        elif code:
            code_display = code
        else:
            code_display = "Code point not recorded"

        searchable = " ".join((source, glyph, code, filename)).lower()
        cards.append(
            f"""
            <article class="symbol-card" data-search="{html.escape(searchable, quote=True)}"
                     data-source="{html.escape(source, quote=True)}">
              <div class="preview">
                <img loading="lazy" src="{html.escape(relative_src, quote=True)}"
                     alt="{html.escape(glyph, quote=True)}"
                     onerror="this.closest('.symbol-card').classList.add('broken')">
              </div>
              <div class="meta">
                <div class="glyph-name" title="{html.escape(glyph, quote=True)}">{html.escape(glyph)}</div>
                <div class="code">{html.escape(code_display)}</div>
                <div class="source">{html.escape(source)}</div>
                <div class="filename" title="{html.escape(filename, quote=True)}">{html.escape(filename)}</div>
              </div>
            </article>
            """
        )

    return cards


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--symbol-dir", type=Path, default=DEFAULT_SYMBOL_DIR)
    parser.add_argument("--manifest", type=Path, default=None,
                        help="Manifest path (default: <symbol-dir>/manifest.json)")
    parser.add_argument("--output", type=Path, default=None,
                        help="HTML output path (default: <symbol-dir>/index.html)")
    args = parser.parse_args()

    symbol_dir = args.symbol_dir.resolve()
    manifest = args.manifest or (symbol_dir / "manifest.json")
    output = (args.output or (symbol_dir / "index.html")).resolve()

    if not symbol_dir.is_dir():
        parser.error(f"Symbol directory does not exist: {symbol_dir}")

    cards = build_cards(symbol_dir, manifest)
    if not cards:
        parser.error(f"No SVG symbols found in {symbol_dir}")

    sources = sorted({
        # Extract source labels from each card's data-source attribute.
        # The labels are already escaped in the HTML; use the records again
        # for the filter list where possible.
        html.unescape(card.split('data-source="', 1)[1].split('"', 1)[0])
        for card in cards if 'data-source="' in card
    })
    options = "\n".join(
        f'<option value="{html.escape(source, quote=True)}">{html.escape(source)}</option>'
        for source in sources
    )

    document = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AWIPS II Weather Symbol Catalog</title>
<style>
  :root {{
    color-scheme: light dark;
    --page: #f4f6f8; --panel: #fff; --ink: #18212b; --muted: #647181;
    --line: #dce2e8; --accent: #1769aa; --tile: #fff;
  }}
  @media (prefers-color-scheme: dark) {{
    :root {{
      --page: #111820; --panel: #19232d; --ink: #e7edf3; --muted: #a5b1bd;
      --line: #34414d; --accent: #80bfff; --tile: #f8fafc;
    }}
  }}
  * {{ box-sizing: border-box; }}
  body {{ margin: 0; background: var(--page); color: var(--ink);
         font: 15px/1.45 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }}
  header {{ padding: 28px clamp(18px, 4vw, 56px) 20px; background: var(--panel);
            border-bottom: 1px solid var(--line); }}
  h1 {{ margin: 0 0 6px; font-size: clamp(1.5rem, 3vw, 2.1rem); }}
  .intro {{ margin: 0; color: var(--muted); }}
  .controls {{ display: flex; flex-wrap: wrap; gap: 10px; margin-top: 20px; }}
  input, select {{ min-height: 42px; border: 1px solid var(--line); border-radius: 8px;
                   background: var(--page); color: var(--ink); padding: 8px 12px; font: inherit; }}
  input {{ flex: 1 1 280px; }}
  select {{ flex: 0 1 240px; }}
  #count {{ align-self: center; color: var(--muted); font-size: .9rem; }}
  main {{ padding: 22px clamp(14px, 3vw, 42px) 48px; }}
  .grid {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 14px; }}
  .symbol-card {{ min-width: 0; overflow: hidden; border: 1px solid var(--line);
                  border-radius: 11px; background: var(--panel); }}
  .preview {{ height: 148px; display: grid; place-items: center; margin: 10px;
              border-radius: 7px; background-color: var(--tile);
              background-image: linear-gradient(45deg,#e9edf1 25%,transparent 25%),
                linear-gradient(-45deg,#e9edf1 25%,transparent 25%),
                linear-gradient(45deg,transparent 75%,#e9edf1 75%),
                linear-gradient(-45deg,transparent 75%,#e9edf1 75%);
              background-size: 16px 16px; background-position: 0 0,0 8px,8px -8px,-8px 0; }}
  .preview img {{ display: block; width: 88%; height: 88%; object-fit: contain; }}
  .meta {{ padding: 0 12px 12px; }}
  .glyph-name {{ font-weight: 650; overflow-wrap: anywhere; }}
  .code, .source, .filename {{ color: var(--muted); font-size: .78rem; overflow-wrap: anywhere; }}
  .source {{ margin-top: 5px; }}
  .filename {{ margin-top: 2px; }}
  .broken .preview::after {{ content: "SVG could not be loaded"; color: #9b3030; font-size: .8rem; }}
  .empty {{ padding: 36px 12px; color: var(--muted); text-align: center; }}
  footer {{ padding: 0 clamp(18px, 4vw, 56px) 28px; color: var(--muted); font-size: .8rem; }}
</style>
</head>
<body>
<header>
  <h1>AWIPS II Weather Symbol Catalog</h1>
  <p class="intro">Browse the extracted SVG glyphs. Search by glyph name, source font, code point, or filename.</p>
  <div class="controls">
    <input id="search" type="search" placeholder="Search symbols…" autocomplete="off" aria-label="Search symbols">
    <select id="source" aria-label="Filter by source">
      <option value="">All source fonts</option>
      {options}
    </select>
    <span id="count" aria-live="polite"></span>
  </div>
</header>
<main>
  <section class="grid" id="grid">
    {''.join(cards)}
  </section>
  <div class="empty" id="empty" hidden>No symbols match those filters.</div>
</main>
<footer>SVG previews are loaded from the neighboring files in this directory. Keep this HTML file alongside the extracted SVGs.</footer>
<script>
  const search = document.getElementById('search');
  const source = document.getElementById('source');
  const cards = [...document.querySelectorAll('.symbol-card')];
  const count = document.getElementById('count');
  const empty = document.getElementById('empty');

  function filterCards() {{
    const term = search.value.trim().toLowerCase();
    const selectedSource = source.value;
    let visible = 0;
    for (const card of cards) {{
      const matches = (!term || card.dataset.search.includes(term)) &&
                      (!selectedSource || card.dataset.source === selectedSource);
      card.hidden = !matches;
      if (matches) visible++;
    }}
    count.textContent = `${{visible.toLocaleString()}} of ${{cards.length.toLocaleString()}} symbols`;
    empty.hidden = visible !== 0;
  }}
  search.addEventListener('input', filterCards);
  source.addEventListener('change', filterCards);
  filterCards();
</script>
</body>
</html>
"""
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(document, encoding="utf-8")
    print(f"Wrote catalog with {len(cards)} symbols: {output}")


if __name__ == "__main__":
    main()

