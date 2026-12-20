#!/usr/bin/env python3
"""Build the map behind the Shared and Electric Mobility figure on the Research page.

    python3 -I _tools/build-korea-map.py CACHE_FOLDER

Downloads public data into CACHE_FOLDER (files already there are reused), reduces it to what
a 480 x 240 drawing needs, and writes lib/areas/shared-ev-map.js. Only needed when the map
changes. Python standard library only. It borrows helpers from build-sector-maps.py, which it
imports without running, and it never writes lib/sector-maps.js.

Sources
    Korean expressways, 2011 traffic  github.com/kaist-comet/KoreanExpressway (Chung and Kwon 2015), CC BY-SA 4.0
    Korean national outline           Natural Earth, public domain; Dokdo, which it lacks, from the positions of its two islets
"""

import collections
import csv
import hashlib
import heapq
import importlib.util
import io
import json
import math
import struct
import sys
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "lib" / "areas" / "shared-ev-map.js"

# build-sector-maps.py has a dash in its name and a __main__ guard: load it as a module, which runs nothing,
# and leave no bytecode beside it.
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("sector_maps", HERE / "build-sector-maps.py")
maps = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(maps)
maps.CACHE = Path(sys.argv[1] if len(sys.argv) > 1 else "korea-map-cache")  # where download() looks

EXPRESSWAYS = "https://raw.githubusercontent.com/kaist-comet/KoreanExpressway/68029d8ecb7488cccbcf19f552090573bac922c4/2011/"
NATURAL_EARTH_SHA256 = "efc59726337323058f9446210adc96673179cd344e053666ee3d28cb58ba2b05"  # ne_10m_admin_1_states_provinces.zip, as checked
DOKDO = [(131.8697, 37.2414), (131.8644, 37.2422)]  # Dongdo and Seodo, longitude and latitude
JEJU, ULLEUNGDO = (126.53, 33.50), (130.86, 37.50)  # a point on each island, to check that the map keeps it

KM = 0.39          # drawing units per km: South Korea from its north end to Jeju fits the height
LEFT = 4           # where the westernmost point of the mainland goes
SMALLEST = 6       # islands of smaller area (square units) are left out
EAST = 210         # nothing of the map lies further right: the chart starts there
ISLET = 1.3        # radius of each Dokdo islet in units, so that the island shows at all


def check(condition, message):
    if not condition:
        raise SystemExit(f"build-korea-map: {message}")


# ------------------------------------------------------------------ Expressways

def table(name):
    """Rows of a CSV of the expressway data. The files start with a byte-order mark and end lines with \\r."""
    text = maps.download(f"kex-{name}", EXPRESSWAYS + name).read_bytes().decode("utf-8-sig")
    return list(csv.reader(io.StringIO(text.replace("\r\n", "\n").replace("\r", "\n"))))


def expressways():
    """Interchanges, links in tenths of a km keyed by their two ends, and the 2011 trips between interchanges."""
    nodes = table("node.csv")
    check(nodes[0][:3] == ["Name", "Latitude", "Longitude"] and nodes[0][3] == "Object-ID", "node.csv has new columns")
    nodes = nodes[1:]
    check(len(nodes) == 324, f"{len(nodes)} interchanges, not 324")
    check([int(row[3]) for row in nodes] == list(range(1, 325)), "Object-IDs must run from 1 to 324 in order")
    places = [(float(row[2]), float(row[1])) for row in nodes]  # longitude, latitude

    arcs = table("arc_oneway.csv")
    header = arcs[0]
    check(header[3:5] == ["From_No", "To_No"] and header[9] == "Revised Distance", "arc_oneway.csv has new columns")
    links = {}
    for row in arcs[1:]:
        a, b, km = int(row[3]) - 1, int(row[4]) - 1, float(row[9])
        check(0 <= a < 324 and 0 <= b < 324 and a != b and 0 < km < 100, f"link {row[0]} is broken")
        key, tenths = (min(a, b), max(a, b)), round(10 * km)  # integer tenths make every comparison with the range exact
        check(links.get(key, tenths) == tenths, f"link {row[0]} repeats another with a different length")
        links[key] = tenths
    check(len(arcs) - 1 == 441 and len(links) == 440, f"{len(links)} links from {len(arcs) - 1} rows, not 440 from 441")

    demand = [[int(v) for v in row] for row in table("demand_matrix.csv") if row]
    check(len(demand) == 324 and all(len(row) == 324 and min(row) >= 0 for row in demand), "the demand matrix is not 324 by 324")
    total = sum(v for i, row in enumerate(demand) for j, v in enumerate(row) if i != j)
    check(total == 961_107_328, f"{total:,} trips, not the paper's 961,107,328")
    return places, links, demand


def natural_earth():
    """The states and provinces file of Natural Earth, from the cache or downloaded, if its sha256 is NATURAL_EARTH_SHA256."""
    path = maps.download("natural-earth-states.zip", maps.BORDER)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != NATURAL_EARTH_SHA256:
        sys.exit(f"natural-earth-states.zip: {path} (from {maps.BORDER}) has sha256 {digest}, but this script was checked with {NATURAL_EARTH_SHA256}.\n"
                 "If Natural Earth released a new version, check the new file and the map (province count, Dokdo, Jeju, Ulleungdo), "
                 "then update NATURAL_EARTH_SHA256. If the copy in the cache is only damaged, delete it and run again.")
    return path


def distances(n, links):
    """Shortest path lengths between all interchanges in tenths of a km (Dijkstra from each)."""
    around = [[] for _ in range(n)]
    for (a, b), length in links.items():
        around[a].append((b, length))
        around[b].append((a, length))
    lengths = []
    for start in range(n):
        far, heap = [math.inf] * n, [(0, start)]
        far[start] = 0
        while heap:
            d, v = heapq.heappop(heap)
            if d > far[v]:
                continue
            for u, length in around[v]:
                if d + length < far[u]:
                    far[u] = d + length
                    heapq.heappush(heap, (far[u], u))
        lengths.append(far)
    check(all(d < math.inf for d in lengths[0]), "the network is not connected")
    return lengths


def sources(pairs):
    """
    Few interchanges that touch every pair: the figure traces the shortest paths of all trips from
    one tree per source, so fewer sources make its first round faster. Greedy, ties by number.
    """
    left, chosen = set(range(len(pairs))), []
    while left:
        count = collections.Counter(v for q in left for v in pairs[q])
        best = min(count, key=lambda v: (-count[v], v))
        chosen.append(best)
        left = {q for q in left if best not in pairs[q]}
    return chosen


# ------------------------------------------------------------------- Outline

def transverse_mercator(lon, lat, lon0, k0):
    """
    Meters on a transverse Mercator projection, with the series of ten_tm() in build-sector-maps.py,
    which fixes Alberta's meridian and scale. Here they are those of UTM-K (EPSG:5179).
    """
    a, f = 6378137.0, 1 / 298.257222101
    e2 = f * (2 - f)
    ep = e2 / (1 - e2)
    p, dl = math.radians(lat), math.radians(lon - lon0)
    n = a / math.sqrt(1 - e2 * math.sin(p) ** 2)
    t, c, aa = math.tan(p) ** 2, ep * math.cos(p) ** 2, dl * math.cos(p)
    m = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * p
             - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * p)
             + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * p)
             - 35 * e2 ** 3 / 3072 * math.sin(6 * p))
    x = k0 * n * (aa + (1 - t + c) * aa ** 3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * ep) * aa ** 5 / 120)
    y = k0 * (m + n * math.tan(p) * (aa ** 2 / 2 + (5 - t + 9 * c + 4 * c * c) * aa ** 4 / 24
                                    + (61 - 58 * t + t * t + 600 * c - 330 * ep) * aa ** 6 / 720))
    return x, y


def utm_k(lon, lat):
    return transverse_mercator(lon, lat, 127.5, 0.9996)


def shapefile_records(archive, field, value):
    """
    The rings of every polygon in a zipped shapefile whose `field` equals `value`, one list per record.
    shapefile_rings() in build-sector-maps.py finds only the first, and it copies the rest of the
    table for every row it tests, which is slow for the 4,596 rows of Natural Earth.
    """
    with zipfile.ZipFile(archive) as files:
        shp, dbf = (files.read(next(n for n in files.namelist() if n.endswith(end))) for end in (".shp", ".dbf"))
    count, header, width = struct.unpack("<IHH", dbf[4:12])
    start, at, column = 1, 32, None
    while dbf[at] != 13:
        if dbf[at:at + 11].split(b"\0")[0].decode() == field:
            column = slice(start, start + dbf[at + 16])
        start, at = start + dbf[at + 16], at + 32
    check(column is not None, f"the shapefile has no field {field}")
    cell = lambda i: dbf[header + i * width + column.start:header + i * width + column.stop].decode("utf-8", "replace").strip(" \0")
    records, at = [], 100
    for i in range(count):
        length = struct.unpack(">I", shp[at + 4:at + 8])[0]
        if cell(i) == value:
            parts, points = struct.unpack("<II", shp[at + 44:at + 52])
            starts = [*struct.unpack(f"<{parts}I", shp[at + 52:at + 52 + 4 * parts]), points]
            flat = struct.unpack(f"<{2 * points}d", shp[at + 52 + 4 * parts:at + 52 + 4 * parts + 16 * points])
            records.append([[flat[2 * k:2 * k + 2] for k in range(a, b - 1)] for a, b in zip(starts, starts[1:])])
        at += 8 + 2 * length
    return records


def outer_rings(records):
    """The outline of a country from its provinces: a border two provinces share appears in both
    directions and cancels; the remaining edges chain into the coastline and the land border."""
    edges = collections.Counter((p, q) for rings in records for ring in rings for p, q in zip(ring, ring[1:] + ring[:1]))
    following = collections.defaultdict(list)
    for p, q in edges:
        if (q, p) not in edges:
            following[p].append(q)
    rings = []
    for start in list(following):
        while following[start]:
            ring, p = [start], following[start].pop()
            while p != start:
                ring.append(p)
                p = following[p].pop()
            rings.append(ring)
    return rings


def islet(center, radius):
    """A small octagon: Dokdo's islets are far smaller than a stroke at this scale."""
    return [(center[0] + radius * math.cos(k * math.pi / 4), center[1] + radius * math.sin(k * math.pi / 4)) for k in range(8)]


# ------------------------------------------------------------------- The map

def korea():
    places, links, demand = expressways()
    n = len(places)

    provinces = shapefile_records(natural_earth(), "adm0_a3", "KOR")
    check(len(provinces) == 17, f"{len(provinces)} Korean provinces in Natural Earth, not 17")
    near_dokdo = [p for rings in provinces for ring in rings for p in ring if math.dist(p, DOKDO[0]) < 0.2]
    check(not near_dokdo, "Natural Earth now has Dokdo: drop the islets added here")
    rings = sorted(([utm_k(*p) for p in ring] for ring in outer_rings(provinces)), key=maps.area, reverse=True)
    west = min(x for x, _ in rings[0])  # of the mainland, the largest ring
    across = lambda x: LEFT + KM * (x - west) / 1000

    kept = [ring for ring in rings if KM * KM * maps.area(ring) / 1e6 >= SMALLEST
            and 1 <= min(across(x) for x, _ in ring) and max(across(x) for x, _ in ring) <= EAST]
    north, south = max(y for ring in kept for _, y in ring), min(y for ring in kept for _, y in ring)
    top = (maps.H - KM * (north - south) / 1000) / 2  # the same margin above Korea and below Jeju
    at = lambda lon, lat: (lambda x, y: (across(x), top + KM * (north - y) / 1000))(*utm_k(lon, lat))
    drawn = lambda ring: [(across(x), top + KM * (north - y) / 1000) for x, y in ring]

    outline = [drawn(ring) for ring in kept]
    for name, point in (("Jeju", JEJU), ("Ulleungdo", ULLEUNGDO)):
        check(any(maps.inside(at(*point), [ring]) for ring in outline), f"the map lost {name}")
    # Small islands keep more of their shape, so that Ulleungdo stays round on sharp screens.
    outline = [maps.simplify_ring(ring, 0.6 if maps.area(ring) > 20 else 0.3) for ring in outline] + [islet(at(*p), ISLET) for p in DOKDO]

    D = distances(n, links)
    pairs = []
    for i in range(n):
        for j in range(i + 1, n):
            volume = demand[i][j] + demand[j][i]
            if D[i][j] > 1000 and volume >= 20000:  # longer than 100 km, the shortest range
                pairs.append((volume, i, j))
    pairs.sort(key=lambda t: (-t[0], t[1], t[2]))
    order = {v: k for k, v in enumerate(sources([(i, j) for _, i, j in pairs]))}
    trips = [(i, j) if order.get(i, n) < order.get(j, n) else (j, i) for _, i, j in pairs]

    every = [p for ring in outline for p in ring]
    return {
        "km": KM,
        "outline": [maps.tenths(ring) for ring in outline],
        "nodes": maps.tenths(at(*p) for p in places),
        "links": [v for (a, b), length in sorted(links.items()) for v in (a, b, length)],
        "trips": [v for (volume, _, _), (a, b) in zip(pairs, trips) for v in (a, b, round(volume / 100))],
    }, {
        "pairs": pairs, "sources": len(order), "rings": len(outline), "points": len(every),
        "x": (min(x for x, _ in every), max(x for x, _ in every)), "y": (min(y for _, y in every), max(y for _, y in every)),
        "dokdo": [at(*p) for p in DOKDO], "long volume": sum(demand[i][j] for i in range(n) for j in range(n) if i != j and D[i][j] > 1000),
    }


if __name__ == "__main__":
    maps.CACHE.mkdir(parents=True, exist_ok=True)
    data, facts = korea()
    pairs = facts["pairs"]
    print(f"outline: {facts['rings']} rings, {facts['points']} points, x {facts['x'][0]:.1f} to {facts['x'][1]:.1f}, "
          f"y {facts['y'][0]:.1f} to {facts['y'][1]:.1f}; Dokdo at {', '.join(f'({x:.1f}, {y:.1f})' for x, y in facts['dokdo'])}")
    xs, ys = data["nodes"][0::2], data["nodes"][1::2]
    print(f"interchanges: x {min(xs) / 10} to {max(xs) / 10}, y {min(ys) / 10} to {max(ys) / 10}")
    volume = sum(v for v, _, _ in pairs)
    print(f"trips: {len(pairs):,} pairs, {volume:,} trips, {100 * volume / facts['long volume']:.0f}% of the "
          f"{facts['long volume']:,} trips longer than 100 km; traced from {facts['sources']} sources")
    notice = __doc__[__doc__.index("Sources"):].strip().replace("\n", "\n// ")
    body = json.dumps(data, separators=(",", ":"))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(f"""// Written by _tools/build-korea-map.py. Coordinates are in tenths of a drawing unit.
//
// {notice}
//
// This file adapts the Korean Expressway Network Data and is shared under CC BY-SA 4.0.
//
// km       drawing units per km
// outline  rings of the coast, the islands and the land border
// nodes    x, y of the 324 interchanges; node i is Object-ID i + 1 in node.csv
// links    a, b, length in tenths of a km of the 440 links, a < b
// trips    from, to, 2011 trips both ways in hundreds, for the pairs of interchanges more than
//          100 km apart with at least 20,000 trips, busiest first; few interchanges start them all

export const expressways = {body};
""")
    sizes = ", ".join(f"{key} {len(json.dumps(data[key], separators=(',', ':'))):,}" for key in ("outline", "nodes", "links", "trips"))
    print(f"wrote {OUT.name}: {OUT.stat().st_size:,} bytes ({sizes})")
