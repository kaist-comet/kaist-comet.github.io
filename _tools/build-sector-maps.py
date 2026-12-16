#!/usr/bin/env python3
"""Build the small maps behind the mobility figures on the home page.

    python3 _tools/build-sector-maps.py CACHE_FOLDER

Downloads public data into CACHE_FOLDER (files already there are reused), reduces it to what
a 480 x 240 drawing needs, and writes lib/sector-maps.js. Only needed when a map changes.
Python standard library only.

Sources
    Roads, rivers, shops, offices (c) OpenStreetMap contributors, ODbL
    Wildfires                    Canadian National Fire Database, Natural Resources Canada
    Forest Protection Area       Government of Alberta, Open Government Licence - Alberta
    Alberta border               Natural Earth, public domain
    Korean district borders      Statistics Korea (SGIS, KOGL Type 1), as edited in
                                 github.com/vuski/admdongkor, CC BY 4.0
    Korean district population   Ministry of the Interior and Safety, resident registration, November 2026
"""

import collections
import csv
import io
import json
import math
import struct
import sys
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

W, H = 480, 240
OUT = Path(__file__).resolve().parent.parent / "lib" / "sector-maps.js"
CACHE = Path(sys.argv[1] if len(sys.argv) > 1 else "sector-maps-cache")

OVERPASS = "https://overpass-api.de/api/interpreter"
ALBERTA = "https://geospatial.alberta.ca/mimas/rest/services/boundaries/forest_protection_area_public/FeatureServer/0/query"
DISTRICTS = "https://raw.githubusercontent.com/vuski/admdongkor/master/ver20261001/HangJeongDong_ver20261001.geojson"
RESIDENTS = "https://jumin.mois.go.kr/downloadCsv.do?searchYearMonth=month&xlsStats=3"
FIRES = "https://cwfis.cfs.nrcan.gc.ca/downloads/nfdb/fire_pnt/current_version/NFDB_point_txt.zip"
BORDER = "https://naciscdn.org/naturalearth/10m/cultural/ne_10m_admin_1_states_provinces.zip"
MAIN_ROADS = '"highway"~"^(motorway|trunk|primary|secondary|tertiary)$"'


# ------------------------------------------------------------------ Downloads

def download(name, url, data=None):
    path = CACHE / name
    for wait in (0, 20, 40, 60):
        if path.exists():
            break
        time.sleep(wait)
        try:
            request = urllib.request.Request(url, data=data, headers={"User-Agent": "map-figure-build/1.0"})
            body = urllib.request.urlopen(request, timeout=180).read()
            if name.endswith("json") and not body.lstrip().startswith(b"{"):
                raise OSError("the server sent an error page")
            path.write_bytes(body)
            print("downloaded", name)
        except OSError as error:
            print(name, error)
    return path


def osm(name, query):
    data = urllib.parse.urlencode({"data": f"[out:json][timeout:120];({query});out geom;"}).encode()
    return json.loads(download(name, OVERPASS, data).read_text())["elements"]


def arcgis(name, url, box=None, **more):
    query = {"where": "1=1", "outFields": "*", "outSR": 4326, "geometryPrecision": 5, "f": "geojson", **more}
    if box:
        query.update(geometry=box, geometryType="esriGeometryEnvelope", inSR=4326)
    return json.loads(download(name, f"{url}?{urllib.parse.urlencode(query)}").read_text())["features"]


# ------------------------------------------------------------------- Geometry

def frame(west, south, east):
    """Map longitude and latitude to the drawing. The north edge follows from its 2:1 shape."""
    scale = W / (east - west)
    stretch = scale / math.cos(math.radians(south + 0.25 * (east - west) * 0.9))
    km = W / ((east - west) * 111.32 * math.cos(math.radians(south)))
    return (lambda lon, lat: ((lon - west) * scale, H - (lat - south) * stretch)), km


def ten_tm(lon, lat):
    """Alberta 10-TM Forest (EPSG:3400), in meters."""
    a, f, k0 = 6378137.0, 1 / 298.257222101, 0.9992
    e2 = f * (2 - f)
    ep = e2 / (1 - e2)
    p, dl = math.radians(lat), math.radians(lon + 115)
    n = a / math.sqrt(1 - e2 * math.sin(p) ** 2)
    t, c, aa = math.tan(p) ** 2, ep * math.cos(p) ** 2, dl * math.cos(p)
    m = a * ((1 - e2 / 4 - 3 * e2 ** 2 / 64 - 5 * e2 ** 3 / 256) * p
             - (3 * e2 / 8 + 3 * e2 ** 2 / 32 + 45 * e2 ** 3 / 1024) * math.sin(2 * p)
             + (15 * e2 ** 2 / 256 + 45 * e2 ** 3 / 1024) * math.sin(4 * p)
             - 35 * e2 ** 3 / 3072 * math.sin(6 * p))
    x = k0 * n * (aa + (1 - t + c) * aa ** 3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * ep) * aa ** 5 / 120)
    y = k0 * (m + n * math.tan(p) * (aa ** 2 / 2 + (5 - t + 9 * c + 4 * c * c) * aa ** 4 / 24
                                    + (61 - 58 * t + t * t + 600 * c - 330 * ep) * aa ** 6 / 720))
    return 500000 + x, y


def simplify(line, gap):
    """Douglas-Peucker."""
    if len(line) < 3:
        return line
    (ax, ay), (bx, by) = line[0], line[-1]
    length = math.hypot(bx - ax, by - ay)
    far, at = 0, 0
    for i, (x, y) in enumerate(line[1:-1], 1):
        d = abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length if length else math.hypot(x - ax, y - ay)
        if d > far:
            far, at = d, i
    if far <= gap:
        return [line[0], line[-1]]
    return simplify(line[:at + 1], gap)[:-1] + simplify(line[at:], gap)


def simplify_ring(ring, gap):
    middle = len(ring) // 2
    return (simplify(ring[:middle + 1], gap)[:-1] + simplify(ring[middle:], gap))[:-1]


def clip_to_frame(ring, pad=4):
    for axis, limit, side in ((0, -pad, 1), (0, W + pad, -1), (1, -pad, 1), (1, H + pad, -1)):
        out = []
        for p, q in zip(ring, ring[1:] + ring[:1]):
            a, b = side * (p[axis] - limit), side * (q[axis] - limit)
            if a >= 0:
                out.append(p)
            if a * b < 0:
                s = a / (a - b)
                out.append((p[0] + s * (q[0] - p[0]), p[1] + s * (q[1] - p[1])))
        ring = out
        if not ring:
            break
    return ring


def area(ring):
    return abs(sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(ring, ring[1:] + ring[:1]))) / 2


def centroid(ring):
    twice = sum(p[0] * q[1] - q[0] * p[1] for p, q in zip(ring, ring[1:] + ring[:1]))
    return tuple(sum((p[k] + q[k]) * (p[0] * q[1] - q[0] * p[1]) for p, q in zip(ring, ring[1:] + ring[:1])) / (3 * twice)
                 for k in (0, 1))


def inside(p, rings):
    odd = False
    for ring in rings:
        for (ax, ay), (bx, by) in zip(ring, ring[1:] + ring[:1]):
            if (ay > p[1]) != (by > p[1]) and p[0] < (bx - ax) * (p[1] - ay) / (by - ay) + ax:
                odd = not odd
    return odd


def rings_of(feature):
    shape = feature["geometry"]
    return [shape["coordinates"]] if shape["type"] == "Polygon" else shape["coordinates"]


def shapefile_rings(archive, field, value):
    """The rings of the one polygon in a zipped shapefile whose `field` equals `value`."""
    with zipfile.ZipFile(archive) as files:
        shp, dbf = (files.read(next(n for n in files.namelist() if n.endswith(end))) for end in (".shp", ".dbf"))
    count, header, width = struct.unpack("<IHH", dbf[4:12])
    start, at = 1, 32
    while dbf[at] != 13:
        if dbf[at:at + 11].split(b"\0")[0].decode() == field:
            column = slice(start, start + dbf[at + 16])
        start, at = start + dbf[at + 16], at + 32
    match = next(i for i in range(count) if dbf[header + i * width:][column].decode("utf-8", "replace").strip(" \0") == value)
    at = 100
    for _ in range(match):
        at += 8 + 2 * struct.unpack(">I", shp[at + 4:at + 8])[0]
    parts, points = struct.unpack("<II", shp[at + 44:at + 52])
    starts = [*struct.unpack(f"<{parts}I", shp[at + 52:at + 52 + 4 * parts]), points]
    flat = struct.unpack(f"<{2 * points}d", shp[at + 52 + 4 * parts:at + 52 + 4 * parts + 16 * points])
    return [[flat[2 * i:2 * i + 2] for i in range(a, b - 1)] for a, b in zip(starts, starts[1:])]


def tenths(points):
    """Flat list of coordinates in tenths of a unit."""
    return [round(10 * v) for p in points for v in p]


# ---------------------------------------------------------------- Road network

def road_network(ways, at, join=4.5, gap=0.5):
    """
    Junctions and the road stretches between them. Junctions closer than `join` units become
    one, which also merges the two sides of divided roads. One-way rules are ignored.
    """
    lines = []
    for way in ways:
        line = [at(p["lon"], p["lat"]) for p in way["geometry"]]
        run = []
        for node, p in zip(way["nodes"], line):
            if -8 < p[0] < W + 8 and -8 < p[1] < H + 8:
                run.append((node, p))
            else:
                lines.append(run)
                run = []
        lines.append(run)
    lines = [line for line in lines if len(line) > 1]
    uses = collections.Counter(node for line in lines for node, _ in line)
    place = {node: p for line in lines for node, p in line}
    ends = {node for line in lines for node in (line[0][0], line[-1][0])} | {node for node, k in uses.items() if k > 1}

    # Each junction joins the nearest center within reach, or becomes a center itself. Busy ones go first.
    hub, spots = {}, collections.defaultdict(list)
    for node in sorted(ends, key=lambda v: (-uses[v], v)):
        x, y = place[node]
        cell = (int(x // join), int(y // join))
        close = [c for i in (-1, 0, 1) for j in (-1, 0, 1) for c in spots[cell[0] + i, cell[1] + j]
                 if math.dist(place[node], place[c]) < join]
        hub[node] = min(close, key=lambda c: math.dist(place[node], place[c]), default=node)
        if hub[node] == node:
            spots[cell].append(node)
    groups = collections.defaultdict(list)
    for node in ends:
        groups[hub[node]].append(place[node])
    middle = {g: (sum(p[0] for p in ps) / len(ps), sum(p[1] for p in ps) / len(ps)) for g, ps in groups.items()}

    roads = {}

    def add(a, b, points):
        if a == b:
            return
        length = sum(math.dist(p, q) for p, q in zip(points, points[1:]))
        key = (min(a, b), max(a, b))
        if key not in roads or length < roads[key][0]:
            roads[key] = (length, points if a < b else points[::-1])

    for line in lines:
        start = 0
        for i in range(1, len(line)):
            if line[i][0] in ends:
                a, b = hub[line[start][0]], hub[line[i][0]]
                add(a, b, [middle[a], *(p for _, p in line[start + 1:i]), middle[b]])
                start = i

    # Join stretches that meet at a point with no other road, then keep the connected part.
    while True:
        touching = collections.defaultdict(list)
        for key in roads:
            for v in key:
                touching[v].append(key)
        for v, keys in touching.items():
            if len(keys) == 2 and -2 < middle[v][0] < W + 2:
                (first, second) = (roads.pop(k)[1] for k in keys)
                a, b = (k[0] if k[1] == v else k[1] for k in keys)
                first = first if first[-1] == middle[v] else first[::-1]
                second = second if second[0] == middle[v] else second[::-1]
                add(a, b, first + second[1:])
                break
        else:
            break
    links = collections.defaultdict(set)
    for a, b in roads:
        links[a].add(b)
        links[b].add(a)
    best, seen = set(), set()
    for v in links:
        if v not in seen:
            group, stack = {v}, [v]
            while stack:
                for u in links[stack.pop()] - group:
                    group.add(u)
                    stack.append(u)
            seen |= group
            best = max(best, group, key=len)
    number = {v: i for i, v in enumerate(sorted(best, key=lambda v: middle[v]))}
    return {
        "junctions": tenths(middle[v] for v in number),
        "roads": [[number[a], number[b], *tenths(simplify(points, gap)[1:-1])]
                  for (a, b), (_, points) in sorted(roads.items()) if a in number],
    }


def nearest_junction(network, p):
    xy = network["junctions"]
    return min(range(len(xy) // 2), key=lambda i: math.dist(p, (xy[2 * i] / 10, xy[2 * i + 1] / 10)))


# ------------------------------------------------------------------- The maps

def river_lines(ways, at):
    """The center lines of rivers inside the frame."""
    rivers = []
    for way in ways:
        if way["type"] == "way" and way.get("tags", {}).get("waterway") == "river":
            run = []
            for p in [at(p["lon"], p["lat"]) for p in way["geometry"]] + [(-999, 0)]:
                if -20 < p[0] < W + 20 and -20 < p[1] < H + 20:
                    run.append(p)
                else:
                    if len(run) > 1:
                        rivers.append(tenths(simplify(run, 0.6)))
                    run = []
    return rivers


def daejeon():
    at, km = frame(127.325, 36.336, 127.440)
    network = road_network(osm("daejeon-roads.json", f"way[{MAIN_ROADS}](36.325,127.325,36.385,127.440);"), at)
    area_of = '(36.31,127.31,36.40,127.46);'
    water = osm("daejeon-river.json", f'way["waterway"="river"]{area_of}way["natural"="water"]["water"="river"]{area_of}'
                                      f'relation["natural"="water"]["water"="river"]{area_of}')
    return {"km": round(km, 2), **network, "rivers": river_lines(water, at)}


def naju():
    """Eup, myeon and dong (the smallest districts) around Naju, with their offices and large food shops."""
    at, km = frame(126.505, 34.886, 126.985)
    box = "(34.88,126.47,35.14,127.02)"
    network = road_network(osm("jeonnam-roads.json", f"way[{MAIN_ROADS}]{box};"), at, join=5)
    place = lambda e: at(e.get("lon") or e["center"]["lon"], e.get("lat") or e["center"]["lat"])
    offices = [place(e) for e in centers("jeonnam-offices.json", f'nwr["amenity"="townhall"]{box};')]
    shops = [place(e) for e in centers("jeonnam-shops.json", f'nwr["shop"~"^(supermarket|mall|department_store|wholesale)$"]{box};')]

    form = {"sltOrgType": 1, "sltOrgLvl1": "A", "sltOrgLvl2": "", "gender": "gender", "genderPer": "genderPer",
            "generation": "generation", "sltUndefType": "", "searchYearStart": 2026, "searchMonthStart": 11,
            "searchYearEnd": 2026, "searchMonthEnd": 11, "sltOrderType": 1, "sltOrderValue": "ASC", "category": "month"}
    table = download("korea-residents.csv", RESIDENTS, urllib.parse.urlencode(form).encode()).read_text("cp949")
    residents = {row[0][-11:-1]: int(row[1].replace(",", "")) for row in csv.reader(io.StringIO(table)) if row[0].endswith(")")}

    districts = []
    for district in json.loads(download("korea-districts.geojson", DISTRICTS).read_text())["features"]:
        name, code = (district["properties"][key] for key in ("adm_nm", "adm_cd2"))
        if not name.startswith("전남광주"):
            continue
        whole = max(([at(*p) for p in rings[0][:-1]] for rings in rings_of(district)), key=area)
        ring = clip_to_frame(whole)
        if len(ring) < 3 or area(ring) < 60:
            continue
        office = next((p for p in offices if inside(p, [whole])), None)
        shown = office and 14 < office[0] < W - 14 and 14 < office[1] < H - 14 and area(ring) > 0.5 * area(whole)
        districts.append({"people": residents[code], "stop": nearest_junction(network, office) if shown else -1,
                          "shape": tenths(simplify_ring(ring, 0.7))})
    return {"km": round(km, 2), **network, "districts": districts,
            "shops": sorted({nearest_junction(network, p) for p in shops if 8 < p[0] < W - 8 and 8 < p[1] < H - 8}),
            "rivers": river_lines(osm("jeonnam-rivers.json", f'way["waterway"="river"]{box};'), at)}


def centers(name, query):
    data = urllib.parse.urlencode({"data": f"[out:json][timeout:120];({query});out tags center;"}).encode()
    return json.loads(download(name, OVERPASS, data).read_text())["elements"]


def alberta(first=2006, last=2025, size=10000):
    outline = [ten_tm(*p) for p in max(shapefile_rings(download("natural-earth-states.zip", BORDER), "name", "Alberta"), key=len)]
    forest = [[[ten_tm(*p) for p in ring] for ring in rings]
              for area_ in arcgis("alberta-forest.json", ALBERTA, maxAllowableOffset=0.01) for rings in rings_of(area_)]
    xs, ys = zip(*outline)
    west, north = math.floor(min(xs) / size), math.floor(max(ys) / size)
    columns, rows = math.floor(max(xs) / size) - west + 1, north - math.floor(min(ys) / size) + 1

    with zipfile.ZipFile(download("canada-fires.zip", FIRES)) as archive:
        name = next(n for n in archive.namelist() if n.endswith(".txt"))
        with archive.open(name) as raw:
            fires = collections.Counter()
            for row in csv.DictReader(io.TextIOWrapper(raw, "utf-8", errors="replace")):
                if row["SRC_AGENCY"] == "AB" and row["MONTH"] == "7" and first <= int(row["YEAR"]) <= last:
                    x, y = ten_tm(float(row["LONGITUDE"]), float(row["LATITUDE"]))
                    fires[math.floor(x / size) - west, north - math.floor(y / size)] += 1

    # One character per cell. Keep full counts beyond 'z' separately for patrol planning.
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    grid, overflow, most = [], [], 0
    for r in range(rows):
        line = ""
        for c in range(columns):
            center = ((west + c + 0.5) * size, (north - r + 0.5) * size)
            if not any(inside(center, rings) for rings in forest):
                line += "."
                continue
            count = fires[c, r]
            most = max(most, count)
            if count >= len(digits):
                overflow.append([c, r, count])
            line += digits[min(count, len(digits) - 1)]
        grid.append(line)
    protected = sum(ch != "." for line in grid for ch in line)
    print(f"Alberta: {sum(fires.values())} July fires, {protected} protected cells, at most {most} fires in a cell "
          f"({most / ((last - first + 1) * 31 * 12):.5f} per two hours)")
    to_cell = lambda p: (p[0] / size - west, north + 1 - p[1] / size)
    return {"years": [first, last], "cellKm": size / 1000, "grid": grid, "overflow": overflow,
            "border": tenths(simplify_ring([to_cell(p) for p in outline], 0.25))}


if __name__ == "__main__":
    CACHE.mkdir(parents=True, exist_ok=True)
    maps = {"daejeon": daejeon(), "alberta": alberta(), "naju": naju()}
    for name in ("daejeon", "naju"):
        m = maps[name]
        print(name, len(m["junctions"]) // 2, "junctions,", len(m["roads"]), "roads,", m["km"], "units per km")
    stops = [d for d in maps["naju"]["districts"] if d["stop"] >= 0]
    print("naju", len(maps["naju"]["districts"]), "districts,", len(stops), "of them with an office in the frame,", len(maps["naju"]["shops"]), "large shops")
    notice = __doc__[__doc__.index("Sources"):].strip().replace("\n", "\n// ")
    body = "\n".join(f"export const {name} = {json.dumps(m, separators=(',', ':'))};" for name, m in maps.items())
    OUT.write_text(f"// Written by _tools/build-sector-maps.py. Coordinates are in tenths of a drawing unit.\n//\n// {notice}\n\n{body}\n")
    print("wrote", OUT.name, OUT.stat().st_size // 1024, "KB")
