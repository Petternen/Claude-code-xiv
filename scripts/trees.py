"""Builds public/trees.json: how tall spruce, pine and broadleaf forest grows in every municipality.

Reads every forest cell (16×16 m) in NIBIO's national forest resource map SR16 (NLOD licence), whose
heights come from laser scanning calibrated against field plots. "Height" is the dominant height: the
mean of the hundred largest trees per hectare.

Usage: python3 scripts/trees.py <SRRTRESLAG.tif> <SRROHOYDE.tif> <N250 .gdb>
Source: https://kart8.nibio.no/uttak_Download/sr16raster/0000_25833_sr16_RASTER.zip
"""

import json
import sys

import numpy as np
import pyogrio
import rasterio
import shapely
from rasterio.features import rasterize
from rasterio.windows import Window

SPECIES = 3  # 1 spruce, 2 pine, 3 broadleaf
BINS = 500  # decimetres

meta, _, geometry, columns = pyogrio.raw.read(sys.argv[3], layer="N250_AdministrativeOmråder_omrade")
row = dict(zip(meta["fields"], columns))
shapes = shapely.from_wkb(geometry)
numbers = sorted(set(row["kommunenummer"]))
index = {n: i for i, n in enumerate(numbers)}
names = dict(zip(row["kommunenummer"], row["kommunenavn"]))
area = [index[n] for n in row["kommunenummer"]]

counts = np.zeros((len(numbers), SPECIES + 1, BINS), dtype=np.int64)
with rasterio.open(sys.argv[1]) as species, rasterio.open(sys.argv[2]) as height:
    assert species.shape == height.shape and species.transform == height.transform
    step = 2048
    for top in range(0, species.height, step):
        window = Window(0, top, species.width, min(step, species.height - top))
        kind = species.read(1, window=window)
        if not (kind > 0).any():
            continue
        tall = height.read(1, window=window)
        where = rasterize(
            zip(shapes, area), out_shape=kind.shape, transform=species.window_transform(window), fill=-1, dtype="int16"
        )
        ok = (kind >= 1) & (kind <= SPECIES) & (tall > 0) & (tall < BINS) & (where >= 0)
        flat = (where[ok].astype(np.int64) * (SPECIES + 1) + kind[ok]) * BINS + tall[ok]
        counts += np.bincount(flat, minlength=counts.size).reshape(counts.shape)
        print(f"{100 * (top + step) / species.height:.0f} %", flush=True)


def percentile(histogram: np.ndarray, q: float) -> float:
    return round(int(np.searchsorted(np.cumsum(histogram), histogram.sum() * q)) / 10, 1)


out = []
for number, i in index.items():
    total = counts[i].sum()
    kinds = []
    for k in range(1, SPECIES + 1):
        h = counts[i, k]
        # Fewer than 40 cells (1 hectare) says nothing about the municipality.
        kinds.append([round(100 * h.sum() / total), *(percentile(h, q) for q in (0.5, 0.9, 0.99))] if h.sum() >= 40 else None)
    # Forest area in km².
    out.append([number, names[number], round(total * 256 / 1e6), kinds])
with open("public/trees.json", "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
print(len(out), "municipalities,", round(counts.sum() * 256 / 1e6), "km² forest")
