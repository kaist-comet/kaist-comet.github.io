// Checks of the Shared and Electric Mobility figure (lib/areas/shared-ev.js). The map is held
// against great-circle distances; the shortest paths against Floyd-Warshall and the shared solver;
// the one-way rule against a battery that drains link by link and against an expanded network of
// stations; each year's stations against all nodes and all pairs; the charging stops against all
// subsets; and the words of the figure against its drawing.
// Run by build-sector-figures.mjs and check-area-figure.mjs.

import assert from 'node:assert/strict';
import { opening, pose } from '../../lib/sector-drawings.js';
import { randomizer, shortestPaths } from '../../lib/sector-solvers.js';
import { expressways } from '../../lib/areas/shared-ev-map.js';
import {
    bestStations, chargeExpressways, completes, expresswayNetwork, fewestStops, figure, forwardMyopic, longStretches, pathTree, tripPaths
} from '../../lib/areas/shared-ev.js';

const random = randomizer(5);
const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));
const integer = (low, high) => low + Math.floor(random() * (high - low + 1));
const sum = list => list.reduce((a, b) => a + b, 0);
const near = (a, b, gap = 1e-6, what = '') => assert.ok(Math.abs(a - b) <= gap, `${what} ${a} should equal ${b}`.trim());
const pairsOf = list => many(list.length / 2, i => [list[2 * i] / 10, list[2 * i + 1] / 10]);
const gap = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const GOLD = '#f4ae33', WHITE = '#fff';

/** Kilometers along the globe (haversine on a sphere of the Earth's mean radius). */
function greatCircle([lon1, lat1], [lon2, lat2]) {
    const rad = Math.PI / 180, a = Math.sin((lat2 - lat1) * rad / 2) ** 2
        + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin((lon2 - lon1) * rad / 2) ** 2;
    return 2 * 6371.0088 * Math.asin(Math.sqrt(a));
}

const cross = (ring, i) => { const [p, q] = [ring[i], ring[(i + 1) % ring.length]]; return p[0] * q[1] - q[0] * p[1]; };
const area = ring => Math.abs(sum(ring.map((_, i) => cross(ring, i)))) / 2;
/** The center of mass of the area inside a ring. */
const middle = ring => {
    const twice = sum(ring.map((_, i) => cross(ring, i)));
    return [0, 1].map(k => sum(ring.map((p, i) => (p[k] + ring[(i + 1) % ring.length][k]) * cross(ring, i))) / (3 * twice));
};

/**
 * The data: its counts, the map scale against the link lengths, and the islands where they are on
 * the globe. Three interchanges from node.csv anchor the islands: their distances on the map, in km,
 * must match great-circle distances.
 */
function checkKoreaMap() {
    const { km, outline, nodes, links, trips } = expressways, places = pairsOf(nodes);
    assert.ok(km >= 0.37 && km <= 0.39, `${km} units per km`);
    assert.equal(places.length, 324);
    assert.equal(links.length, 3 * 440);
    assert.equal(trips.length, 3 * 1231);
    for (let k = 0; k < links.length; k += 3) assert.ok(links[k] < links[k + 1] && links[k + 2] > 0 && links[k + 2] < 1000, `link ${k / 3}`);
    for (let k = 3; k < trips.length; k += 3) assert.ok(trips[k + 2] <= trips[k - 1], 'busiest trips first');
    assert.ok(trips.every((v, k) => k % 3 === 2 ? v >= 200 : v >= 0 && v < 324), 'at least 20,000 trips a pair');

    // A road of 20 km or more is never shorter than the straight line, and the median road is about 1.1
    // times as long. Shorter links can be: the data places some interchanges a few km off their ends.
    const ratio = e => links[3 * e + 2] / 10 / (gap(places[links[3 * e]], places[links[3 * e + 1]]) / km);
    const ratios = many(440, ratio).sort((a, b) => a - b), longest = many(440, e => e).filter(e => links[3 * e + 2] >= 200);
    assert.ok(longest.length > 50 && longest.every(e => ratio(e) > 1), 'a road of 20 km or more that is shorter than the straight line');
    assert.ok(ratios[220] > 1.05 && ratios[220] < 1.2, `the median link is ${ratios[220].toFixed(3)} times the straight line`);

    const rings = outline.map(pairsOf), every = rings.flat();
    assert.ok(every.every(([x, y]) => x >= 0 && x <= 210 && y >= 0 && y <= 240), 'the map stays in its part of the frame');
    near(Math.min(...every.map(p => p[0])), 4, 3, 'west edge');
    // Hajodae, Mokpo and Pohang interchanges (Object-IDs 304, 108 and 300): the north, south and east of the network.
    const anchors = [[303, [128.6957564, 38.02431938]], [107, [126.4226767, 34.83822721]], [299, [129.3105376, 36.04387001]]];
    anchors.forEach(([a, p], i) => anchors.slice(i + 1).forEach(([b, q]) => near(gap(places[a], places[b]) / km, greatCircle(p, q), 0.006 * greatCircle(p, q), 'the scale:')));
    const placed = (point, where, slack) => anchors.forEach(([a, p]) => {
        const far = greatCircle(where, p);
        near(gap(point, places[a]) / km, far, 0.01 * far + slack, 'an island:');
    });
    const byArea = rings.map(ring => ({ ring, km2: area(ring) / km / km })).sort((a, b) => b.km2 - a.km2);
    const jeju = byArea.find(({ ring }) => middle(ring)[1] > 200), ulleungdo = byArea.find(({ ring }) => middle(ring)[0] > 150);
    assert.ok(jeju && jeju.km2 > 1650 && jeju.km2 < 2050, `Jeju is ${jeju?.km2} km2, not about 1,850`);
    placed(middle(jeju.ring), [126.5292, 33.3617], 8); // Hallasan, near the middle of the island
    assert.ok(ulleungdo && ulleungdo.km2 > 55 && ulleungdo.km2 < 95, `Ulleungdo is ${ulleungdo?.km2} km2, not about 73`);
    placed(middle(ulleungdo.ring), [130.866, 37.4995], 3); // Seonginbong, near the middle of the island
    const islets = rings.filter(ring => middle(ring)[0] > 180);
    assert.equal(islets.length, 2, 'Dokdo is two islets');
    placed(middle(islets[0]), [131.8697, 37.2414], 0.3);
    placed(middle(islets[1]), [131.8644, 37.2422], 0.3);
    islets.forEach(ring => assert.ok(area(ring) > 2 && area(ring) < 6, 'small, but large enough to see'));
}

/** Independent rule 1: drive with a battery, charging to full at every station. */
function byBattery({ nodes, at }, stations, range) { // at in tenths of a km
    let left = 10 * range;
    for (let s = 1; s < nodes.length; s++) {
        left -= at[s] - at[s - 1];
        if (left < 0) return false;
        if (stations[nodes[s]]) left = 10 * range;
    }
    return true;
}

/** Independent rule 2: the expanded network of MirHassani and Ebrazi (2013), for one-way trips. */
function byExpandedNetwork({ nodes, at }, stations, range) {
    const points = [0, ...nodes.map((v, s) => s).filter(s => s > 0 && s < nodes.length - 1 && stations[nodes[s]]), nodes.length - 1];
    const reached = new Set([0]);
    for (const i of points) {
        if (!reached.has(i)) continue;
        for (const j of points) if (j > i && at[j] - at[i] <= 10 * range) reached.add(j);
    }
    return reached.has(nodes.length - 1);
}

/** Shortest path lengths in tenths of a km between all interchanges. */
function floydWarshall(network) {
    const size = network.places.length, D = many(size, i => many(size, j => (i === j ? 0 : Infinity)));
    network.ends.forEach(([a, b], e) => { D[a][b] = D[b][a] = Math.min(D[a][b], network.tenths[e]); });
    for (let k = 0; k < size; k++) for (let i = 0; i < size; i++) for (let j = 0; j < size; j++) if (D[i][k] + D[k][j] < D[i][j]) D[i][j] = D[i][k] + D[k][j];
    return D;
}

const korea = expresswayNetwork(expressways), allPaths = tripPaths(korea, expressways.trips), size = korea.places.length;
let distances = null; // Floyd-Warshall, once

function checkRules() {
    distances ??= floydWarshall(korea);
    // pathTree settles nodes in the order of shortestPaths in sector-solvers.js: the same trees, so the same paths.
    const indices = korea.places.map((_, i) => i), links = korea.links.map((list, v) => list.map(link => ({ ...link, path: [v, link.to] })));
    const shared = from => shortestPaths({ places: indices, links }, from), trees = new Map();
    allPaths.forEach(({ nodes }) => {
        if (!trees.has(nodes[0])) trees.set(nodes[0], shared(nodes[0]));
        assert.deepEqual(nodes, trees.get(nodes[0]).trace(nodes.at(-1)), 'the path of the shared solver');
    });
    many(20, () => {
        const from = integer(0, size - 1), before = pathTree(korea.links, from), tree = shared(from);
        indices.forEach(v => assert.equal(before[v], v === from ? -1 : tree.trace(v).at(-2), 'the tree of the shared solver'));
    });
    allPaths.forEach(({ nodes, at, links, length }) => {
        assert.equal(at.at(-1), distances[nodes[0]][nodes.at(-1)], 'a shortest path');
        assert.equal(at.at(-1), sum(links.map(e => korea.tenths[e])));
        links.forEach((e, s) => assert.deepEqual([...korea.ends[e]].sort((a, b) => a - b), [nodes[s], nodes[s + 1]].sort((a, b) => a - b)));
        near(length, at.at(-1) / 10);
        assert.ok(at.at(-1) > 1000, 'only trips longer than 100 km are shipped');
    });
    let yes = 0;
    many(3000, () => {
        const path = allPaths[integer(0, allPaths.length - 1)], stations = new Uint8Array(size), range = integer(100, 200);
        many(integer(0, 12), () => { stations[path.nodes[integer(0, path.nodes.length - 1)]] = 1; });
        many(integer(0, 20), () => { stations[integer(0, size - 1)] = 1; });
        const answer = completes(path, stations, range);
        assert.equal(answer, byBattery(path, stations, range));
        assert.equal(answer, byExpandedNetwork(path, stations, range));
        assert.equal(answer, !longStretches(path, stations, range).length);
        yes += answer;
    });
    assert.ok(yes > 300 && yes < 2700, `both answers must occur: ${yes} of 3,000 complete`);
}

/** A random network like the expressways: points, a spanning tree of short links, a few more links. */
function randomNetwork(count) {
    const points = many(count, () => [300 * random(), 300 * random()]), links = [];
    const apart = (a, b) => gap(points[a], points[b]);
    for (let v = 1; v < count; v++) links.push([many(v, i => i).reduce((a, b) => (apart(b, v) < apart(a, v) ? b : a)), v]);
    many(Math.floor(count / 3), () => { const [a, b] = [integer(0, count - 1), integer(0, count - 1)]; if (a !== b && apart(a, b) < 120) links.push([a, b]); });
    const tenths = ([a, b]) => Math.round(10 * apart(a, b) * (1 + 0.3 * random())) + 1;
    return { nodes: points.flatMap(p => p.map(v => Math.round(10 * v))), links: links.flatMap(link => [...link, tenths(link)]) };
}

/** The best set of one or two new stations, against every node and every pair. */
function checkYearlyStep() {
    let gains = 0;
    many(150, round => {
        const count = integer(10, 16), network = expresswayNetwork(randomNetwork(count));
        const pairs = many(integer(6, 16), () => { const [o, d] = [integer(0, count - 1), integer(0, count - 1)]; return o === d ? null : [o, d, integer(1, 9)]; }).filter(Boolean);
        const paths = tripPaths(network, pairs.flat()), range = integer(60, 150), none = new Uint8Array(count);
        const weights = paths.map(p => (completes(p, none, range) ? 0 : p.volume)), stations = new Uint8Array(count);
        many(integer(0, 3), () => { stations[integer(0, count - 1)] = 1; });
        const covered = open => sum(paths.map((path, q) => (completes(path, open, range) ? weights[q] : 0))), now = covered(stations);
        for (const k of [1, 2]) {
            let best = { nodes: [], value: -1 };
            for (let u = 0; u < count; u++) {
                if (stations[u]) continue;
                for (const v of k === 1 ? [null] : many(count - u - 1, i => u + 1 + i).filter(v => !stations[v])) {
                    const trial = stations.slice();
                    trial[u] = 1;
                    if (v !== null) trial[v] = 1;
                    const value = covered(trial) - now;
                    if (value > best.value + 1e-9) best = { nodes: v === null ? [u] : [u, v], value };
                }
            }
            const found = bestStations(paths, weights, stations, range, count, k);
            assert.deepEqual(found.nodes, best.nodes, `round ${round}, ${k} stations`);
            near(found.value, best.value);
            gains += best.value > 0;
        }
    });
    assert.ok(gains > 100, `only ${gains} of 300 problems had something to gain`);

    // On the expressways: the best pair against all pairs of nodes on 90 sampled trips.
    many(4, () => {
        const range = 10 * integer(10, 20), paths = many(90, () => allPaths[integer(0, allPaths.length - 1)]), none = new Uint8Array(size);
        const weights = paths.map(p => (completes(p, none, range) ? 0 : integer(1, 30))), stations = new Uint8Array(size);
        many(integer(0, 6), () => { stations[integer(0, size - 1)] = 1; });
        const covered = open => sum(paths.map((path, q) => (completes(path, open, range) ? weights[q] : 0))), now = covered(stations);
        const relevant = [...new Set(paths.flatMap(p => p.nodes))].filter(v => !stations[v]).sort((a, b) => a - b);
        let best = -1;
        relevant.forEach((u, i) => relevant.slice(i + 1).forEach(v => {
            const trial = stations.slice();
            trial[u] = trial[v] = 1;
            best = Math.max(best, covered(trial) - now);
        }));
        const found = bestStations(paths, weights, stations, range, size, 2), open = stations.slice();
        found.nodes.forEach(v => { open[v] = 1; });
        near(found.value, best); // the nodes may differ only by ties with nodes on no sampled trip
        near(covered(open) - now, found.value);
    });
}

/** Every year keeps the stations open and adds new ones; its value is the change in covered weight. */
function checkPlans() {
    many(20, () => {
        const range = 10 * integer(10, 20), perYear = integer(1, 2), none = new Uint8Array(size);
        const weights = allPaths.map(p => (completes(p, none, range) ? 0 : integer(0, 3)));
        const plan = forwardMyopic(allPaths, weights, range, perYear, 5, size), open = new Uint8Array(size);
        let before = 0;
        for (const { added, value, done } of plan) {
            assert.equal(added.length, perYear);
            for (const v of added) { assert.equal(open[v], 0, 'a new station'); open[v] = 1; }
            const now = sum(weights.map((w, q) => (done[q] ? w : 0)));
            near(now - before, value);
            assert.ok(now >= before, 'coverage never falls');
            done.forEach((ok, q) => assert.equal(ok, completes(allPaths[q], open, range)));
            before = now;
        }
    });
}

/** The fewest stops on a path, by trying every subset of its stations. */
function leastStops(at, open, range) {
    const candidates = at.flatMap((_, s) => (open[s] && s && s < at.length - 1 ? [s] : []));
    let least = Infinity;
    for (let set = 0; set < 1 << candidates.length; set++) {
        const points = [0, ...candidates.filter((_, i) => set >> i & 1), at.length - 1];
        if (points.every((s, i) => !i || at[s] - at[points[i - 1]] <= 10 * range)) least = Math.min(least, points.length - 2);
    }
    return least;
}

/** The car charges only when it must: as few stops as any set of stations on its path. */
function checkStops() {
    many(400, () => {
        const length = integer(1000, 5000), at = [0, ...new Set(many(integer(3, 12), () => integer(1, length - 1)))].sort((a, b) => a - b).concat(length);
        const path = { nodes: at.map((_, s) => s), at }, open = new Uint8Array(at.length), range = integer(80, 200);
        at.forEach((_, s) => { if (s && s < at.length - 1 && random() < 0.5) open[s] = 1; });
        const stops = fewestStops(path, open, range), least = leastStops(at, open, range);
        assert.equal(least === Infinity, stops === null);
        if (stops) {
            assert.equal(stops.length, least);
            const points = [0, ...stops, at.length - 1];
            assert.ok(stops.every(s => open[s]), 'stops only at stations');
            assert.ok(points.every((s, i) => !i || at[s] - at[points[i - 1]] <= 10 * range), 'the car never runs out');
        }
        assert.equal(stops !== null, completes(path, open, range));
    });
}

/* ---------------------------------------- The words of the figure against its drawing */

const numbers = text => text.replaceAll(',', '').match(/\d+/g).map(Number);
const attribute = (tag, name) => tag.match(new RegExp(` ${name}="([^"]*)"`))?.[1];
const tags = (markup, name) => [...markup.matchAll(new RegExp(`<${name} [^>]*>`, 'g'))].map(m => m[0]);
const placeOf = new Map(korea.places.map((p, v) => [`${p[0]} ${p[1]}`, v]));
const nodeAt = (x, y) => { const v = placeOf.get(`${x} ${y}`); assert.ok(v !== undefined, `no interchange at ${x} ${y}`); return v; };
/** The straight segments of flow paths, each with the width it is drawn with. */
const segments = paths => paths.flatMap(tag => [...attribute(tag, 'd').matchAll(/M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)/g)]
    .map(m => ({ key: m.slice(1).join(' '), width: Number(attribute(tag, 'stroke-width')) })));

/** The finished picture and the captions: years, stations, shares, the range, the trip and its stops. */
function checkChargingFigure() {
    distances ??= floydWarshall(korea);
    for (const seed of [...many(12, i => i + 1), figure.seed]) {
        const scene = pose(chargeExpressways, randomizer(seed)), final = scene.draw(Infinity);
        const [years, stations, share] = numbers(scene.caption(Infinity));
        const tubes = tags(scene.backdrop, 'rect').filter(tag => attribute(tag, 'opacity') === '0.12');
        assert.equal(tubes.length, years, 'a bar for every year');
        const [top, height] = ['y', 'height'].map(name => Number(attribute(tubes[0], name)));
        const dots = tags(final, 'circle').filter(tag => attribute(tag, 'fill') === GOLD);
        assert.equal(dots.length, stations, 'every station on the map');
        const bars = tags(final, 'rect').filter(tag => attribute(tag, 'fill') === GOLD);
        const labels = [...final.matchAll(/class="sector-gate">(\d+)%</g)].map(m => Number(m[1]));
        assert.equal(bars.length, years);
        assert.deepEqual(labels.length, years);
        bars.forEach((tag, t) => {
            near(Number(attribute(tag, 'y')) + Number(attribute(tag, 'height')), top + height, 0.011, 'bars stand on the axis:');
            near(100 * Number(attribute(tag, 'height')) / height, labels[t], 0.51, 'a bar and its label:');
            if (t) assert.ok(labels[t] > labels[t - 1], 'every year adds trips');
        });
        assert.equal(labels.at(-1), share, 'the caption gives the last bar');
        assert.match(scene.alt, new RegExp(`from ${labels[0]}% to ${share}%`));

        // Gold flows are trips that the car can make: part of the white ones, never wider.
        const white = new Map(segments(tags(scene.backdrop, 'path').filter(tag => attribute(tag, 'stroke') === WHITE)).map(s => [s.key, s.width]));
        const gold = segments(tags(final, 'path').filter(tag => attribute(tag, 'stroke') === GOLD));
        assert.ok(gold.length > 20, 'gold flows');
        for (const { key, width } of gold) assert.ok(width <= white.get(key), `a gold link that carries no white trips: ${key}`);

        // The range: the caption, the label and the length of the battery, which is also the scale.
        const [range] = numbers(scene.caption(0));
        assert.match(scene.caption(0), /\d\u00a0km range/, 'a no-break space keeps the range with its unit');
        const battery = tags(scene.backdrop, 'rect').find(tag => attribute(tag, 'fill') === 'none');
        assert.match(scene.backdrop, new RegExp(`>${range} km<`));
        near(Number(attribute(battery, 'width')), range * expressways.km, 0.011, 'the battery is the range at map scale:');

        // The trip: a shortest path longer than the range, driven with the fewest stops at the stations shown.
        const route = tags(scene.draw(0.5), 'path').find(tag => attribute(tag, 'stroke-dasharray') === '2 3');
        const nodes = attribute(route, 'd').slice(1).split('L').map(point => nodeAt(...point.split(' ').map(Number)));
        const at = [0];
        nodes.slice(1).forEach((v, s) => {
            const e = korea.ends.findIndex(([a, b]) => (a === nodes[s] && b === v) || (a === v && b === nodes[s]));
            assert.ok(e >= 0, 'the route follows expressways');
            at.push(at[s] + korea.tenths[e]);
        });
        assert.equal(at.at(-1), distances[nodes[0]][nodes.at(-1)], 'the trip takes a shortest path');
        assert.ok(at.at(-1) > 10 * range, 'the trip is longer than the range');
        const open = nodes.map(v => dots.some(tag => nodeAt(Number(attribute(tag, 'cx')), Number(attribute(tag, 'cy'))) === v));
        const words = scene.caption(scene.seconds - 0.01), stops = words.includes('one charging stop') ? 1 : numbers(words)[0];
        assert.equal(stops, leastStops(at, open, range), 'the fewest charging stops');
        assert.match(words, /\d\u00a0km trip/, 'a no-break space keeps the trip with its unit');
        assert.equal(Math.round(at.at(-1) / 10), numbers(words).at(-1), 'the length of the trip');
        assert.match(scene.alt, new RegExp(`a ${Math.round(at.at(-1) / 10)} km trip with ${stops === 1 ? 'one charging stop' : `${stops} charging stops`}`));

        // Out of charge after the range in the first act; then the battery turns gold once per stop.
        const [x, y] = ['x', 'y'].map(name => Number(attribute(battery, name)) + 1);
        const fill = time => tags(scene.draw(time), 'rect').find(tag => Math.abs(attribute(tag, 'x') - x) < 0.011 && Math.abs(attribute(tag, 'y') - y) < 0.011);
        assert.equal(fill(2), undefined, 'the battery is empty');
        const s = at.findIndex(position => position >= 10 * range), part = (10 * range - at[s - 1]) / (at[s] - at[s - 1]);
        const [p, q] = [korea.places[nodes[s - 1]], korea.places[nodes[s]]], stopped = scene.draw(2).match(/translate\(([\d.]+) ([\d.]+)\)/).slice(1).map(Number);
        near(gap(stopped, [p[0] + part * (q[0] - p[0]), p[1] + part * (q[1] - p[1])]), 0, 0.02, 'the car stops after the range:');
        let charging = 0, before = false;
        for (let time = 2.6; time < scene.seconds; time += 0.01) {
            const now = attribute(fill(time) ?? '', 'fill') === GOLD;
            charging += now && !before;
            before = now;
        }
        assert.equal(charging, stops, 'the battery charges at every stop');
    }
}

/** The finished still, as the build writes it: seed 18, a range of 140 km and two stations a year for five years. */
function checkStill() {
    const still = opening(figure);
    assert.equal(still.caption(Infinity), 'After 5 years, 10 stations let EVs make 84% of the long trips shown.');
    assert.deepEqual([...still.draw(Infinity).matchAll(/>(\d+)%</g)].map(m => +m[1]), [25, 48, 64, 75, 84], 'the bars of the five years');
}

export const checks = [checkKoreaMap, checkRules, checkYearlyStep, checkPlans, checkStops, checkChargingFigure, checkStill];
