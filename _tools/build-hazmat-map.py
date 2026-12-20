#!/usr/bin/env python3
"""Build the Albany hazmat network behind the hazmat figure on the Research page.

    python3 -I _tools/build-hazmat-map.py CACHE_FOLDER [OUTPUT]

Downloads the Albany network of the lab's hazmat studies into CACHE_FOLDER (files already there are
reused), traces the network's own map for the drawing, and writes lib/areas/hazmat-map.js. Only needed
when the data changes. Python standard library, plus pdftocairo, pdftotext and pdfimages from Poppler.
Every input must have the sha256 in SHA256 below, so that a change upstream stops the build instead of
quietly changing the data.

Sources
    Albany hazmat network   Toumazis, Kwon and Batta (2013), github.com/kaist-comet/Hazmat-Network-Data:
                            roads, miles, accident chances, and the people within a mile of each road
                            (2010 US Census, by tract)
    Population density      the tract classes shaded in Albany-Network-Map.pdf of the same repository
"""

import collections
import colorsys
import csv
import hashlib
import json
import math
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

DATA = "https://raw.githubusercontent.com/kaist-comet/Hazmat-Network-Data/master/data/"
SHA256 = {  # the inputs this script was checked with
    "Albany-Data.csv": "76463037aee84cdf7674a9e1a600cb928bccca86a91d0fee74767a3883139b04",
    "Albany-Network-Map.pdf": "bc0dfdfaf1ade5988b0e0a7bb1d8661750cdff0857b5bb7d8b43fe825ef901f4",
}
POPPLER = ("pdftocairo", "pdftotext", "pdfimages")
CACHE = Path(sys.argv[1] if len(sys.argv) > 1 else "hazmat-map-cache")
OUT = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parent.parent / "lib" / "areas" / "hazmat-map.js"

LEFT, TOP, HEIGHT = 6, 6, 228  # the map fills the left of the 480 x 240 frame
RATE = 5e-7                    # accident chance per mile, the same on every road of the data
CELL = 2                       # drawing units per cell of the population grid
REACH = 10                     # shading farther than this from every road is left out
GREEN, RED = "rgb(0%, 100%, 0%)", "rgb(90.194702%, 0%, 0%)"  # junction markers; origin and destination of the paper


def download(name):
    """The file `name` of the data repository, from CACHE or downloaded into it, if its sha256 is the one in SHA256."""
    path = CACHE / name
    if path.exists():
        data, where = path.read_bytes(), f"the copy in {path}"
    else:
        print("downloading", name)
        data, where = urllib.request.urlopen(DATA + name, timeout=120).read(), f"the download from {DATA + name}"
    digest = hashlib.sha256(data).hexdigest()
    if digest != SHA256[name]:
        sys.exit(f"{name}: {where} has sha256 {digest}, but this script was checked with {SHA256[name]}.\n"
                 "If the data changed on purpose, check the new file and the figure, then update SHA256.")
    if not path.exists():
        path.write_bytes(data)
    return path


def run(*command):
    return subprocess.run(command, capture_output=True, check=True).stdout.decode()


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


def read_ppm(path):
    data = path.read_bytes()
    parts, i = [], 0
    while len(parts) < 4:
        while data[i:i + 1].isspace():
            i += 1
        if data[i:i + 1] == b"#":
            while data[i:i + 1] != b"\n":
                i += 1
            continue
        j = i
        while not data[j:j + 1].isspace():
            j += 1
        parts.append(data[i:j])
        i = j
    return int(parts[1]), int(parts[2]), data[i + 1:]


# ------------------------------------------------------------------ The map, in points from the top left of the page

def in_legend(p):
    return p[0] < 60 and p[1] > 500


def trace(pdf):
    svg = run("pdftocairo", "-svg", str(pdf), "-")
    glyphs = {}
    for name, d in re.findall(r'<g id="(glyph-\d+-\d+)">\s*<path d="([^"]*)"', svg):
        numbers = list(map(float, re.findall(r"-?[\d.]+", d)))
        if numbers:
            glyphs[name] = ((min(numbers[0::2]) + max(numbers[0::2])) / 2, (min(numbers[1::2]) + max(numbers[1::2])) / 2)
    marks = collections.defaultdict(list)
    for attributes, uses in re.findall(r"<g ([^>]*)>((?:\s*<use [^>]*>)+)\s*</g>", svg):
        fill = re.search(r'fill="([^"]*)"', attributes)
        if not fill or fill.group(1) not in (GREEN, RED):
            continue
        for name, x, y in re.findall(r'href="#(glyph-\d+-\d+)" x="([-\d.]+)" y="([-\d.]+)"', uses):
            p = (float(x) + glyphs[name][0], float(y) + glyphs[name][1])
            if not in_legend(p):
                marks[fill.group(1)].append((name, p))
    markers = [p for _, p in marks[GREEN]]
    reds = dict(marks[RED])  # the star is the origin, node 1; the square the destination, node 12
    assert len(markers) == 88 and len(reds) == 2, (len(markers), len(reds))
    arcs = []
    for attributes in re.findall(r"<path ([^>]*)/>", svg):
        if 'stroke-width="1.91989"' not in attributes:
            continue
        a, b, c, d, e, f = map(float, re.search(r'transform="matrix\(([^)]*)\)"', attributes).group(1).split(","))
        points = []
        for command, numbers in re.findall(r"([MLC])([^MLCZ]*)", re.search(r' d="([^"]*)"', attributes).group(1)):
            numbers = list(map(float, re.findall(r"-?[\d.]+", numbers)))
            points.append((numbers[-2], numbers[-1]))
        points = [(a * x + c * y + e, b * x + d * y + f) for x, y in points]
        if not (in_legend(points[0]) and in_legend(points[-1])):
            arcs.append(points)
    assert len(arcs) == 149, len(arcs)
    # The shading is a 300 dpi raster in 17 strips, each drawn upside down: row r of a strip lies 0.239986 r points above `top`.
    heights = dict(re.findall(r'<image id="([^"]+)"[^>]* height="(\d+)"', svg))
    strips = [(float(top), int(heights[name])) for name, top in
              re.findall(r'href="#([^"]+)" transform="matrix\(0\.239986, 0, 0, -0\.239986, 0, ([\d.]+)\)"', svg)]
    assert len(strips) == 17, len(strips)
    words = re.findall(r'<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">(\d+)</word>', run("pdftotext", "-bbox", str(pdf), "-"))
    labels = {int(n): ((float(x0) + float(x1)) / 2, (float(y0) + float(y1)) / 2) for x0, y0, x1, y1, n in words
              if round(float(y1) - float(y0), 1) == 13.4}
    assert sorted(labels) == [n for n in range(1, 91) if n not in (23, 31)], sorted(labels)  # 23 and 31 sit too close
    return markers, reds, arcs, strips, labels


def junctions(markers, reds, arcs, labels, links):
    """Which marker is which node: the only assignment under which the arcs join the nodes of the data's links."""
    places = markers + [reds["glyph-1-2"], reds["glyph-1-0"]]
    nearest = lambda p: min(range(len(places)), key=lambda j: math.dist(p, places[j]))
    ends = [(nearest(arc[0]), nearest(arc[-1])) for arc in arcs]
    assert all(math.dist(arc[0], places[a]) < 5 and math.dist(arc[-1], places[b]) < 5 for arc, (a, b) in zip(arcs, ends))
    near = collections.defaultdict(set)
    for a, b in ends:
        near[a].add(b)
        near[b].add(a)
    linked = collections.defaultdict(set)
    for a, b, *_ in links:
        linked[a].add(b)
        linked[b].add(a)
    options = {n: sorted(range(len(places)), key=lambda j: math.dist(labels[n], places[j]))[:4] if n in labels else range(len(places))
               for n in range(1, 91)}
    order, chosen, used, found = sorted(range(1, 91), key=lambda n: (n not in labels, n)), {}, set(), []

    def search(k):
        if len(found) > 1:
            return
        if k == len(order):
            found.append(dict(chosen))
            return
        n = order[k]
        for j in options[n]:
            if j not in used and len(linked[n]) == len(near[j]) and all(chosen[m] in near[j] for m in linked[n] if m in chosen):
                chosen[n] = j
                used.add(j)
                search(k + 1)
                del chosen[n]
                used.discard(j)
    search(0)
    assert len(found) == 1, len(found)
    where = found[0]
    assert where[1] == len(places) - 2 and where[12] == len(places) - 1
    by_ends = {frozenset(e): i for i, e in enumerate(ends)}
    paths = []
    for a, b, *_ in links:
        arc = arcs[by_ends[frozenset((where[a], where[b]))]]
        if math.dist(arc[0], places[where[a]]) > math.dist(arc[-1], places[where[a]]):
            arc = arc[::-1]
        paths.append([places[where[a]]] + arc[1:-1] + [places[where[b]]])
    assert len({frozenset((where[a], where[b])) for a, b, *_ in links}) == 149
    return [places[where[n]] for n in range(1, 91)], paths


# ------------------------------------------------------------------ Population density classes from the map's shading

def shade(rgb):
    """The class of a pixel of the tract shading: 0 to 100, 101 to 1,000, 1,001 to 10,000, more people per square mile."""
    h, s, v = colorsys.rgb_to_hsv(*(c / 255 for c in rgb))
    h *= 360
    if s < 0.1 or v < 0.55:
        return None  # roads, labels, background
    if 47 <= h < 90:
        return 0
    if 30 <= h < 47:
        return 1
    if 17 <= h < 30:
        return 2
    if h < 17 or h > 300:
        return 3
    return None


def classes(pdf, strips, corner, scale, columns, rows):
    folder = CACHE / "strips"
    folder.mkdir(exist_ok=True)
    subprocess.run(["pdfimages", str(pdf), str(folder / "s")], check=True)
    images = [read_ppm(folder / f"s-{k:03d}.ppm") for k in range(len(strips))]
    assert [h for _, h, _ in images] == [h for _, h in strips]  # pdfimages lists the strips in the order they are drawn

    def pixel(x, y):
        for k in range(len(strips) - 1, -1, -1):  # the strip drawn last wins
            w, h, data = images[k]
            r = int((strips[k][0] - y) / 0.239986)
            if 0 <= r < h:
                c = int(x / 0.239986)
                return tuple(data[3 * (r * w + c):3 * (r * w + c) + 3]) if 0 <= c < w else None
        return None
    grid = []
    for j in range(rows):
        line = []
        for i in range(columns):
            votes = collections.Counter()
            for sy in range(6):
                for sx in range(6):
                    rgb = pixel(corner[0] + (i + (sx + 0.5) / 6) * CELL / scale, corner[1] + (j + (sy + 0.5) / 6) * CELL / scale)
                    k = shade(rgb) if rgb else None
                    if k is not None:
                        votes[k] += 1
            line.append(votes.most_common(1)[0][0] if votes else 0)
        grid.append(line)
    return grid


def outlines(grid, roads):
    """Closed outlines of the cells of each class or more (marching squares), near the roads only."""
    segments = [(p, q) for road in roads for p, q in zip(road, road[1:])]

    def far(x, y):
        best = math.inf
        for (ax, ay), (bx, by) in segments:
            dx, dy = bx - ax, by - ay
            s = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy))) if dx or dy else 0
            best = min(best, math.hypot(x - ax - s * dx, y - ay - s * dy))
        return best > REACH
    rows, columns = len(grid), len(grid[0])
    grid = [[0 if far(LEFT + CELL * (i + 0.5), TOP + CELL * (j + 0.5)) else grid[j][i] for i in range(columns)] for j in range(rows)]
    table = {1: [("L", "B")], 2: [("B", "R")], 3: [("L", "R")], 4: [("R", "T")], 5: [("L", "T"), ("R", "B")], 6: [("B", "T")],
             7: [("L", "T")], 8: [("T", "L")], 9: [("T", "B")], 10: [("T", "R"), ("B", "L")], 11: [("T", "R")], 12: [("R", "L")],
             13: [("R", "B")], 14: [("B", "L")]}
    result = []
    for level in (1, 2, 3):
        inside = lambda i, j: 0 <= j < rows and 0 <= i < columns and grid[j][i] >= level
        following = {}
        for j in range(-1, rows):
            for i in range(-1, columns):
                case = inside(i, j) * 8 + inside(i + 1, j) * 4 + inside(i + 1, j + 1) * 2 + inside(i, j + 1)
                middle = {"T": (2 * i + 1, 2 * j), "R": (2 * i + 2, 2 * j + 1), "B": (2 * i + 1, 2 * j + 2), "L": (2 * i, 2 * j + 1)}
                for p, q in table.get(case, []):
                    following.setdefault(middle[p], []).append(middle[q])
        rings = []
        while following:
            start = p = next(iter(following))
            ring = [start]
            while True:
                q = following[p].pop()
                if not following[p]:
                    del following[p]
                if q == start:
                    break
                ring.append(q)
                p = q
            points = [(LEFT + CELL * (x / 2 + 0.5), TOP + CELL * (y / 2 + 0.5)) for x, y in ring]
            half = len(points) // 2
            points = (simplify(points[:half + 1], 0.45)[:-1] + simplify(points[half:] + [points[0]], 0.45))[:-1]
            if len(points) >= 3:
                rings.append(points)
        result.append(rings)
    return result


def tenths(points):
    return [round(10 * round(v, 1)) for p in points for v in p]


if __name__ == "__main__":
    missing = [tool for tool in POPPLER if shutil.which(tool) is None]
    if missing:
        sys.exit(f"Missing {', '.join(missing)}, from Poppler. Install Poppler (brew install poppler, or apt install poppler-utils), then run again.")
    CACHE.mkdir(parents=True, exist_ok=True)
    pdf = download("Albany-Network-Map.pdf")
    rows = list(csv.reader(download("Albany-Data.csv").read_text().splitlines()))[1:]
    links = [(int(r[0]), int(r[1]), float(r[2]), float(r[3]), float(r[4]), float(r[5])) for r in rows if r]
    assert len(links) == 149
    for a, b, miles, chance, people, density in links:
        assert abs(chance - RATE * miles) <= 1e-9 * chance, (a, b)                         # the same chance per mile
        assert abs(people - density * (2 * miles + math.pi)) <= 1e-6 * people, (a, b)       # the people within a mile
    markers, reds, arcs, strips, labels = trace(pdf)
    places, paths = junctions(markers, reds, arcs, labels, links)
    points = [p for arc in arcs for p in arc]
    corner = (min(p[0] for p in points), min(p[1] for p in points))
    width, height = max(p[0] for p in points) - corner[0], max(p[1] for p in points) - corner[1]
    scale = HEIGHT / height
    at = lambda p: (LEFT + (p[0] - corner[0]) * scale, TOP + (p[1] - corner[1]) * scale)
    roads = [[(round(x, 1), round(y, 1)) for x, y in simplify([at(p) for p in path], 0.4)] for path in paths]
    grid = classes(pdf, strips, corner, scale, int(round(width * scale / CELL)) + 1, int(round(HEIGHT / CELL)) + 1)
    albany = {
        "junctions": tenths([at(p) for p in places]),
        "roads": [[a - 1, b - 1, *tenths(road[1:-1])] for (a, b, *_), road in zip(links, roads)],
        "miles": [miles for _, _, miles, *_ in links],
        "people": [round(people) for *_, people, _ in links],
        "population": [[tenths(ring) for ring in rings] for rings in outlines(grid, roads)],
    }
    print(f"Albany: {width * scale:.1f} x {HEIGHT} units, {scale * 16.95:.2f} units per mile,",
          sum(len(road) for road in roads), "road points,", [len(rings) for rings in albany["population"]], "outlines")
    notice = __doc__[__doc__.index("Sources"):].strip().replace("\n", "\n// ")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("// Written by _tools/build-hazmat-map.py. Coordinates are in tenths of a drawing unit.\n//\n"
                   f"// {notice}\n\nexport const albany = {json.dumps(albany, separators=(',', ':'))};\n")
    print("wrote", OUT, OUT.stat().st_size // 1024, "KB")
