"""Builds public/places.json from Kartverket's N250–N2000 map data (CC BY 4.0).

The smallest map scale that still prints a name tells how important the place is, so that is kept as
its rank: 0 = shown on the national overview map, 3 = only on the 1:250 000 map.

Usage: python3 scripts/places.py <folder>
where <folder> holds N250/ N500/ N1000/ N2000/ with unpacked FGDB, and ssr/ with the unpacked place-name
register in GML. All from https://nedlasting.geonorge.no/geonorge/Basisdata/
"""

import glob
import json
import re
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import pyogrio
import shapely
from pyproj import Transformer

KINDS = {
    0: ("fjell", "topp", "fjellområde", "berg", "egg", "tind", "nut", "varde"),
    1: ("innsjø", "vann", "fjord", "isbre", "sundISjø", "fjordmunning", "sjøstykke", "tjern"),
    2: ("by", "tettsted", "tettbebyggelse", "bygdelagBygd", "grend"),
    3: ("turisthytte",),
}
KIND = {t: k for k, types in KINDS.items() for t in types}
KIND.pop("fjellområde")  # An area has no single point to measure the distance to.

places: dict[tuple, list] = {}
for rank, scale in enumerate(("N2000", "N1000", "N500", "N250")):
    gdb = glob.glob(f"{sys.argv[1]}/{scale}/*.gdb")[0]
    meta, _, _, columns = pyogrio.raw.read(gdb, layer=f"{scale}_Stedsnavn_tekstplassering", read_geometry=False)
    row = dict(zip(meta["fields"], columns))
    for i, kind in enumerate(row["navneobjekttype"]):
        if kind not in KIND or row["objtype"][i] != "StedsnavnTekst":
            continue
        name = row["fulltekst"][i]
        number = row["stedsnummer"][i]
        if not name or number != number:
            continue
        key = (int(number), KIND[kind])
        lang = row["sprak"][i] or ""
        old = places.get(key)
        if old is None:
            places[key] = [name, KIND[kind], rank, 0.0, 0.0, lang]
        elif old[5] != "norsk" and lang == "norsk":
            old[0], old[5] = name, lang

# The map text sits beside its place, up to several km away. The register has the true position.
wanted = {str(number) for number, _ in places}
position: dict[str, tuple[float, float]] = {}
NUMBER = re.compile(rb"<app:stedsnummer>(\d+)<")
COORDINATES = re.compile(rb"<gml:pos(?:List)?[^>]*>([^<]+)<")
rest = b""
with open(glob.glob(f"{sys.argv[1]}/ssr/*.gml")[0], "rb") as gml:
    while chunk := gml.read(1 << 25):
        *members, rest = (rest + chunk).split(b"</gml:featureMember>")
        for member in members:
            number = NUMBER.search(member)
            if not number or number[1].decode() not in wanted:
                continue
            values = [float(v) for c in COORDINATES.findall(member) for v in c.split()]
            if values:
                xs, ys = values[::2], values[1::2]
                position[number[1].decode()] = ((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2)
for (number, _), place in list(places.items()):
    if str(number) in position:
        place[3], place[4] = position[str(number)]
    else:
        del places[(number, place[1])]

# Heights: the terrain at the registered point, or a surveyed summit right beside it when that is higher.
to_degrees = Transformer.from_crs(25833, 4258, always_xy=True)
peaks = [p for p in places.values() if p[1] == 0]


def heights(batch: list[list]) -> list[float]:
    points = json.dumps([[round(p[3], 1), round(p[4], 1)] for p in batch], separators=(",", ":"))
    query = urllib.parse.urlencode({"koordsys": 25833, "punkter": points})
    for attempt in range(6):  # The service sometimes leaves a request hanging.
        try:
            with urllib.request.urlopen(f"https://ws.geonorge.no/hoydedata/v1/punkt?{query}", timeout=12) as r:
                return [p["z"] or 0 for p in json.load(r)["punkter"]]
        except OSError as error:
            print("retry", attempt + 1, error, flush=True)
    raise SystemExit("The height service does not answer")


batches = [peaks[i : i + 50] for i in range(0, len(peaks), 50)]
with ThreadPoolExecutor(6) as pool:
    terrain = [z for zs in pool.map(heights, batches) for z in zs]
meta, _, geometry, columns = pyogrio.raw.read(glob.glob(f"{sys.argv[1]}/N250/*.gdb")[0], layer="N250_Høyde_posisjon")
surveyed = shapely.from_wkb(geometry)
metres = dict(zip(meta["fields"], columns))["hoyde"]
tree = shapely.STRtree(surveyed)
for place, z in zip(peaks, terrain):
    near = tree.query(shapely.Point(place[3], place[4]).buffer(350))
    place.append(round(max([z, *(float(metres[i]) for i in near)])))

out = []
for name, kind, rank, x, y, _, *height in sorted(places.values(), key=lambda p: (p[2], p[1], p[0])):
    lon, lat = to_degrees.transform(x, y)
    out.append([name, kind, rank, round(lat, 5), round(lon, 5), *height])
with open("public/places.json", "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
print(len(out), "places", {k: sum(p[1] == k for p in out) for k in KINDS})
