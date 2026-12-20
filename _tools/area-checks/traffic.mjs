// Checks of the Traffic Networks and Equilibrium figure (lib/areas/traffic.js). The traffic
// assignment is held against bisection on two parallel roads and on Braess's network and against
// the closed form of Pigou's example; the flows of generated cities against the repository's
// Dijkstra, flow conservation and the tolled equilibrium; the conjugate methods against plain
// Frank-Wolfe; the Frank-Wolfe steps shown against an all-or-nothing assignment and a bisection
// line search; the cities against their drawing; and the words of the figure against its marks.
// Run by build-sector-figures.mjs and check-area-figure.mjs.

import assert from 'node:assert/strict';
import { opening, pose, through } from '../../lib/sector-drawings.js';
import { randomizer, shortestPaths } from '../../lib/sector-solvers.js';
import { assignTraffic, figure, linksOf, makeCity, makeTrips, poseTraffic, priceCongestion, tollsFor } from '../../lib/areas/traffic.js';

const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));
const sum = list => list.reduce((a, b) => a + b, 0);
const near = (a, b, gap, what) => assert.ok(Math.abs(a - b) <= gap, `${what}: ${a} should equal ${b} within ${gap}`);
const hypot = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
const pathLength = path => sum(path.slice(1).map((p, i) => hypot(path[i], p)));

/* The model of the spec, written out again: BPR times, marginal times, tolls and road classes. */
const bpr = ({ time, capacity }, x) => time * (1 + 0.15 * (x / capacity) ** 4);
const marginal = ({ time, capacity }, x) => time * (1 + 0.75 * (x / capacity) ** 4);
const hoursOf = (links, flows) => sum(links.map((link, a) => flows[a] * bpr(link, flows[a]))) / 60;
const CLASSES = {
    downtown: { speed: 45, low: 1600, high: 2000 }, avenue: { speed: 50, low: 1800, high: 2400 }, ring: { speed: 40, low: 1400, high: 1800 },
    outer: { speed: 50, low: 3200, high: 4000 }, street: { speed: 30, low: 700, high: 900 }
};
const MIST = '#b4c0db', GOLD = '#f4ae33', BLUE = '#3d5285';
// The holds of the timeline in the spec, and the moments each Frank-Wolfe step has just finished moving (at 1.9 + 0.45 k + 0.36).
const TIMES = { aon: 1.5, equilibrium: 5, steps: [2.1, 2.55, 3, 3.45], stepped: [2.27, 2.72, 3.17, 3.62], tolls: 7 };

/** Root of an increasing function on [low, high] by bisection. */
function bisect(f, low, high) {
    if (f(low) >= 0) return low;
    if (f(high) <= 0) return high;
    for (let i = 0; i < 200; i++) {
        const middle = (low + high) / 2;
        if (f(middle) > 0) high = middle; else low = middle;
    }
    return (low + high) / 2;
}

/** Shortest times from `from` under the given link costs, with the repository's Dijkstra. */
function shortestTimes(nodes, links, costs, from) {
    const network = { places: many(nodes, () => [0, 0]), links: many(nodes, () => []) };
    links.forEach((link, a) => network.links[link.from].push({ to: link.to, length: costs[a], path: [[0, 0], [0, 0]] }));
    return shortestPaths(network, from).length;
}

/** The relative gap of link flows under link costs: how much faster the fastest routes are, as a share of all time spent. */
function relativeGap(nodes, links, trips, flows, cost) {
    const costs = links.map((link, a) => cost(link, flows[a], a)), times = new Map();
    for (const { from } of trips) if (!times.has(from)) times.set(from, shortestTimes(nodes, links, costs, from));
    const spent = sum(links.map((_, a) => costs[a] * flows[a]));
    return (spent - sum(trips.map(({ from, to, amount }) => amount * times.get(from)[to]))) / spent;
}

/** The link flows when every trip takes its fastest route under the given link costs (the repository's Dijkstra). */
function allOrNothing(nodes, links, trips, costs) {
    // Each link's path is its own index, so that a traced route lists the links it uses.
    const network = { places: many(nodes, () => [-1, -1]), links: many(nodes, () => []) }, flows = new Float64Array(links.length), routes = new Map();
    links.forEach((link, a) => network.links[link.from].push({ to: link.to, length: costs[a], path: [[a, a], [a, a]] }));
    for (const { from, to, amount } of trips) {
        if (!routes.has(from)) routes.set(from, shortestPaths(network, from));
        for (const [a] of routes.get(from).trace(to).slice(0, -1)) flows[a] += amount;
    }
    return flows;
}

/** The distance from point p to the segment ab. */
function toSegment(p, a, b) {
    const d = [b[0] - a[0], b[1] - a[1]], t = Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2)));
    return hypot(p, [a[0] + t * d[0], a[1] + t * d[1]]);
}

/** The point halfway along a path, by length. */
function halfway(path) {
    let left = pathLength(path) / 2;
    for (let k = 1; k < path.length; k++) {
        const step = hypot(path[k - 1], path[k]);
        if (left <= step) return path[k - 1].map((v, c) => v + left / step * (path[k][c] - v));
        left -= step;
    }
    return path.at(-1);
}

/** Do the segments pq and uv cross at a point inside both? Touching at an end does not count. */
function properlyCross(p, q, u, v) {
    const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    return side(u, v, p) * side(u, v, q) < -1e-6 && side(p, q, u) * side(p, q, v) < -1e-6;
}

/** Two parallel roads, Pigou's example and Braess's network, against bisection and a closed form. */
function checkAssignment() {
    const random = randomizer(7);
    // Two parallel roads: at the equilibrium both are equally fast, at the optimum their marginal times are equal.
    many(200, () => {
        const links = [0, 1].map(() => ({ from: 0, to: 1, time: 5 + 20 * random(), capacity: 500 + 2000 * random() }));
        const demand = 500 + 4000 * random(), trips = [{ from: 0, to: 1, amount: demand }];
        for (const system of [false, true]) {
            const cost = system ? marginal : bpr, first = bisect(x => cost(links[0], x) - cost(links[1], demand - x), 0, demand);
            for (const method of ['fw', 'cfw', 'bfw']) {
                const { flows } = assignTraffic({ nodes: 2, links, trips }, { system, method, tolerance: 1e-9, most: 20000 });
                near(flows[0], first, 1e-4 * demand, `${method} on two roads, ${system ? 'optimum' : 'equilibrium'}`);
                near(flows[0] + flows[1], demand, 1e-6 * demand, 'the two roads carry the demand');
            }
        }
    });

    // Pigou's example with a BPR road: 1000 (r - 1) / k to the power 1/4 on the first road, with r = 1.5.
    const pigou = [{ from: 0, to: 1, time: 10, capacity: 1000 }, { from: 0, to: 1, time: 15, capacity: 1e9 }];
    const network = { nodes: 2, links: pigou, trips: [{ from: 0, to: 1, amount: 2000 }] };
    for (const method of ['fw', 'bfw']) {
        const ue = assignTraffic(network, { method, tolerance: 1e-10, most: 50000 });
        const so = assignTraffic(network, { system: true, method, tolerance: 1e-10, most: 50000 });
        near(ue.flows[0], 1000 * (0.5 / 0.15) ** 0.25, 1, `${method}: Pigou equilibrium`); // 1351.2
        near(so.flows[0], 1000 * (0.5 / 0.75) ** 0.25, 1, `${method}: Pigou optimum`); // 903.6
        near(1 - hoursOf(pigou, so.flows) / hoursOf(pigou, ue.flows), 0.1205, 0.0005, 'Pigou saving');
        const tolled = assignTraffic(network, { tolls: tollsFor(pigou, so.flows), method, tolerance: 1e-10, most: 50000 });
        near(tolled.flows[0], so.flows[0], 1, 'Pigou with marginal-cost tolls reaches the optimum');
    }

    // Braess's network s, a, b, t with a bridge from a to b. By symmetry the upper and lower routes carry f each
    // and the zigzag s-a-b-t carries z = demand - 2f; bisect on the zigzag time minus the upper time.
    const steep = { time: 4, capacity: 800 }, flat = { time: 15, capacity: 4000 }, bridge = { time: 1, capacity: 3000 };
    const braess = [{ from: 0, to: 1, ...steep }, { from: 1, to: 3, ...flat }, { from: 0, to: 2, ...flat }, { from: 2, to: 3, ...steep }, { from: 1, to: 2, ...bridge }];
    const demand = 1800;
    for (const system of [false, true]) {
        const cost = system ? marginal : bpr;
        const zigzag = bisect(z => {
            const f = (demand - z) / 2;
            return cost(steep, f + z) + cost(bridge, z) + cost(steep, f + z) - (cost(steep, f + z) + cost(flat, f));
        }, 0, demand);
        near(zigzag, system ? 362.55 : 1432.2, 0.01, 'Braess bisection');
        for (const method of ['fw', 'cfw', 'bfw']) {
            const { flows } = assignTraffic({ nodes: 4, links: braess, trips: [{ from: 0, to: 3, amount: demand }] }, { system, method, tolerance: 1e-10, most: 50000 });
            near(flows[4], zigzag, 1e-3 * demand, `${method}: Braess bridge, ${system ? 'optimum' : 'equilibrium'}`);
            near(flows[0], (demand - zigzag) / 2 + zigzag, 1e-3 * demand, `${method}: Braess first road`);
        }
    }
}

/** Generated cities: roads meet only at junctions, times follow the drawn lengths, and the flows pass independent tests. */
function checkCities() {
    const random = randomizer(3);
    let streets = 0, spokes = 0;
    many(20, () => {
        const city = makeCity(random), { places, roads, zones } = city, { trips } = makeTrips(random, city, 0.8 + 0.6 * random());
        spokes += zones.length;
        streets += roads.filter(road => road.kind === 'street').length;
        roads.forEach(({ ends: [i, j], path, kind, capacity, time }, r) => {
            assert.deepEqual([path[0], path.at(-1)], [places[i], places[j]], `road ${r} runs between its two places`);
            const { speed, low, high } = CLASSES[kind];
            assert.ok(capacity >= low && capacity <= high && capacity % 50 === 0, `road ${r}: capacity ${capacity} of a ${kind}`);
            near(time, 60 * pathLength(path) * 0.06 / speed, 1e-9 * time, `road ${r}: free-flow time from the drawn length`);
        });
        // Roads meet only at their ends, so the drawing shows no crossing that the model does not have.
        roads.forEach(({ path }, r) => roads.slice(0, r).forEach(({ path: other }, s) => {
            for (let i = 1; i < path.length; i++) for (let j = 1; j < other.length; j++) {
                assert.ok(!properlyCross(path[i - 1], path[i], other[j - 1], other[j]), `roads ${r} and ${s} cross between junctions`);
            }
        }));

        const links = linksOf(roads), nodes = places.length, network = { nodes, links, trips };
        const ue = assignTraffic(network, { method: 'bfw', tolerance: 1e-4, most: 2000 });
        const so = assignTraffic(network, { system: true, method: 'bfw', tolerance: 1e-4, most: 2000 });
        // 1. No driver gains by switching, and the optimum's marginal times have no gap either (the repository's Dijkstra).
        assert.ok(relativeGap(nodes, links, trips, ue.flows, bpr) < 1e-4, 'the equilibrium has a relative gap below 1e-4');
        assert.ok(relativeGap(nodes, links, trips, so.flows, marginal) < 1e-4, 'the optimum has a relative gap below 1e-4');
        // 2. Every place keeps its flow, and no flow is negative.
        const total = sum(trips.map(trip => trip.amount));
        for (const flows of [ue.flows, so.flows]) {
            const balance = new Float64Array(nodes);
            links.forEach(({ from, to }, a) => { balance[to] += flows[a]; balance[from] -= flows[a]; });
            for (const { from, to, amount } of trips) { balance[to] -= amount; balance[from] += amount; }
            assert.ok(Math.max(...balance.map(Math.abs)) < 1e-9 * total, 'flow is conserved at every place');
            assert.ok(flows.every(v => v >= -1e-9 * total), 'no flow is negative');
        }
        // 3. Under marginal-cost tolls the optimum is an equilibrium, and 4. the solver finds it again from scratch.
        const tolls = links.map(({ time, capacity }, a) => 0.6 * time * (so.flows[a] / capacity) ** 4);
        assert.deepEqual(tollsFor(links, so.flows).map(v => +v.toPrecision(12)), tolls.map(v => +v.toPrecision(12)), 'tolls are x t\'(x)');
        assert.ok(relativeGap(nodes, links, trips, so.flows, (link, x, a) => bpr(link, x) + tolls[a]) < 1e-4, 'the optimum is an equilibrium under its tolls');
        const tolled = assignTraffic({ ...network }, { tolls, method: 'bfw', tolerance: 1e-4, most: 2000 });
        const largest = Math.max(...so.flows);
        so.flows.forEach((v, a) => near(tolled.flows[a], v, 0.1 * largest, 'the tolled equilibrium and the optimum, link by link'));
        near(hoursOf(links, tolled.flows) / hoursOf(links, so.flows), 1, 1e-3, 'the tolled equilibrium and the optimum, total time');
        // 5. The optimum is no slower than the equilibrium.
        assert.ok(hoursOf(links, ue.flows) >= hoursOf(links, so.flows) * (1 - 1e-6), 'the optimum is no slower than the equilibrium');
    });
    // The override: more local streets than the prototype's one to five per city.
    assert.ok(streets >= 1.4 * spokes, `${streets} local streets in cities with ${spokes} spokes`);
}

/** The heat color of the spec: WHITE at v/c 0.7 or less, EMBER at 1.6 or more. */
function heatColor(ratio) {
    const s = Math.min(1, Math.max(0, (ratio - 0.7) / 0.9));
    return [[255, 240], [255, 138], [255, 108]].map(([a, b]) => Math.round(a + s * (b - a)));
}

/** The traffic strokes of a drawing by road: { width, color } for every road whose path is drawn. */
function strokesOf(markup, roads) {
    const index = new Map(roads.map(({ path }, i) => [through(path), i])), found = new Map();
    for (const [, d, color, width] of markup.matchAll(/<path d="([^"]+)" fill="none" stroke="(#[0-9a-f]{3,6})" stroke-width="([\d.]+)"/g)) {
        if (!index.has(d)) continue;
        assert.ok(!found.has(index.get(d)), 'every road is drawn once');
        found.set(index.get(d), { width: +width, color: color.length === 4 ? [255, 255, 255] : [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16)) });
    }
    return found;
}

/** The words and marks of the figure agree with the round it shows. */
function checkTrafficFigure() {
    for (const seed of many(12, i => i + 1)) {
        const problem = pose(poseTraffic, randomizer(seed)), scene = pose(priceCongestion, randomizer(seed));
        const { city: { roads, places }, links, trips, steps, ue, so, gates } = problem, nodes = places.length;

        // The last caption and the alt text: total hours from the flows, rounded to tens, and the saving from those.
        const tens = v => 10 * Math.round(v / 10), number = v => tens(v).toLocaleString('en-US');
        const [before, after] = [ue.flows, so.flows].map(flows => hoursOf(links, flows));
        const percent = Math.round(100 * (1 - tens(after) / tens(before)));
        assert.ok(1 - after / before >= 0.05 && percent >= 5, `seed ${seed}: tolls save at least 5%`);
        const saving = `by ${percent}%, from ${number(before)} to ${number(after)} hours`;
        assert.equal(scene.caption(Infinity), `Tolls cut total travel time ${saving}.`);
        assert.ok(scene.alt.includes(saving) && /simulated/.test(scene.alt) && /static/.test(scene.alt), `seed ${seed}: the alt text gives the saving, says simulated and names the static model`);
        // The steps shown are plain Frank-Wolfe; the equilibrium comes from the bi-conjugate solver (checkSteps, checkCities).
        assert.ok(scene.alt.includes('Frank–Wolfe steps first move traffic to faster routes; a bi-conjugate Frank–Wolfe solver then finds the state where no driver can save time by switching.'),
            `seed ${seed}: the alt text separates the steps shown from the solver that finds the equilibrium`);

        // The equilibrium and the optimum shown are what the captions say (the repository's Dijkstra).
        assert.ok(relativeGap(nodes, links, trips, ue.flows, bpr) < 1e-4, `seed ${seed}: no driver can save time by switching`);
        assert.ok(relativeGap(nodes, links, trips, so.flows, marginal) < 1e-4, `seed ${seed}: the optimum`);

        // The first state routes every driver as if the roads were empty: its free-flow time is the least possible.
        const free = links.map(link => link.time), shortest = new Map();
        for (const { from } of trips) if (!shortest.has(from)) shortest.set(from, shortestTimes(nodes, links, free, from));
        near(sum(links.map((link, a) => link.time * steps[0][a])), sum(trips.map(({ from, to, amount }) => amount * shortest.get(from)[to])),
            1e-9 * sum(links.map((link, a) => link.time * steps[0][a])), `seed ${seed}: the first state uses only routes that are fastest on empty roads`);

        // The empty city is every road of the model, in faint MIST, and nothing else.
        const empty = [...scene.backdrop.matchAll(/<path d="([^"]+)" fill="none" stroke="([^"]+)"/g)].filter(([, , color]) => color === MIST);
        assert.deepEqual(empty.flatMap(([, d]) => d.split(/(?=M)/)).sort(), roads.map(({ path }) => through(path)).sort(), `seed ${seed}: the backdrop draws exactly the roads of the model`);

        // Widths are traffic and colors are congestion, for the first state, the four steps, the equilibrium and the optimum.
        const road = x => roads.map((_, i) => x[2 * i] + x[2 * i + 1]);
        const most = Math.max(...[...steps, ue.flows, so.flows].flatMap(road));
        for (const [time, x] of [[TIMES.aon, steps[0]], ...TIMES.stepped.map((time, k) => [time, steps[k + 1]]), [TIMES.equilibrium, ue.flows], [Infinity, so.flows]]) {
            const drawn = strokesOf(scene.draw(time), roads), flow = road(x);
            roads.forEach(({ capacity }, i) => {
                if (flow[i] <= 1) return assert.ok(!drawn.has(i), `seed ${seed} at ${time} s: road ${i} is empty and stays MIST`);
                assert.ok(drawn.has(i), `seed ${seed} at ${time} s: road ${i} carries ${flow[i].toFixed(0)} vehicles an hour`);
                const { width, color } = drawn.get(i);
                near(width, 1.2 + 8 * flow[i] / most, 0.006, `seed ${seed} at ${time} s: width of road ${i}`);
                const expected = heatColor(Math.max(x[2 * i], x[2 * i + 1]) / capacity);
                color.forEach((v, c) => near(v, expected[c], 1, `seed ${seed} at ${time} s: color of road ${i}`));
            });
        }

        // Gold gates sit across the roads with the largest tolls, at least 36 units apart.
        const tolls = links.map(({ time, capacity }, a) => 0.6 * time * (so.flows[a] / capacity) ** 4);
        const roadToll = roads.map((_, i) => Math.max(tolls[2 * i], tolls[2 * i + 1])), largest = Math.max(...roadToll);
        const end = scene.draw(Infinity);
        const bars = [...end.matchAll(/<path d="M([\d.-]+) ([\d.-]+)L([\d.-]+) ([\d.-]+)" fill="none" stroke="#f4ae33"/g)]
            .map(m => m.slice(1).map(Number)).map(([a, b, c, d]) => ({ ends: [[a, b], [c, d]], center: [(a + c) / 2, (b + d) / 2], half: Math.hypot(c - a, d - b) / 2 }));
        assert.ok(bars.length >= 2 && bars.length <= 5 && bars.length === gates.length, `seed ${seed}: ${bars.length} gates`);
        assert.equal(roadToll[gates[0]], largest, `seed ${seed}: the largest toll has a gate`);
        gates.forEach((i, g) => {
            assert.ok(roadToll[i] >= 0.15 * largest, `seed ${seed}: gate ${g} marks a large toll`);
            near(hypot(bars[g].center, halfway(roads[i].path)), 0, 0.02, `seed ${seed}: gate ${g} sits at the middle of its road`);
            assert.ok(bars[g].half > (1.2 + 8 * road(so.flows)[i] / most) / 2 + 2.9, `seed ${seed}: gate ${g} sticks out of its road`);
            bars.slice(0, g).forEach(other => assert.ok(hypot(bars[g].center, other.center) > 36, `seed ${seed}: gates at least 36 apart`));
        });
        // Each gate, with its BLUE edge (3.5 units each side), keeps at least a unit clear of every town and of downtown.
        const circles = [...end.matchAll(/<circle cx="([\d.-]+)" cy="([\d.-]+)" r="([\d.]+)" fill="#fff" stroke="#3d5285" stroke-width="1.5"/g)].map(m => m.slice(1).map(Number));
        const [square] = [...end.matchAll(/<rect x="([\d.-]+)" y="([\d.-]+)" width="14" height="14" fill="#fff" stroke="#3d5285" stroke-width="2"/g)].map(m => m.slice(1).map(Number));
        assert.ok(circles.length === problem.city.zones.length && square, `seed ${seed}: every town and downtown is drawn`);
        bars.forEach(({ ends: [a, b] }, g) => {
            circles.forEach(([x, y, r]) => assert.ok(toSegment([x, y], a, b) - r - 0.75 - 3.5 >= 1, `seed ${seed}: gate ${g} keeps clear of the town at ${x}, ${y}`));
            const gap = Math.min(...many(401, s => {
                const p = [0, 1].map(c => a[c] + s / 400 * (b[c] - a[c]));
                return Math.hypot(Math.max(Math.abs(p[0] - square[0] - 7) - 8, 0), Math.max(Math.abs(p[1] - square[1] - 7) - 8, 0));
            }));
            assert.ok(gap - 3.5 >= 1, `seed ${seed}: gate ${g} keeps clear of downtown`);
        });

        // Dots are cars. By Little's law they add up to total travel time: 100 at the equilibrium, and the
        // same share fewer at the end as the caption's saving.
        const cars = time => (scene.draw(time).match(/<path d="([^"]*)" fill="none" stroke="#3d5285" stroke-width="2"/)?.[1].match(/h0/g) ?? []).length;
        // (Roads with almost no traffic stay MIST and carry no dots, which may move the rounding by a hair.)
        assert.equal(cars(TIMES.equilibrium), 100, `seed ${seed}: 100 cars at the equilibrium`);
        assert.ok(Math.abs(cars(Infinity) - 100 * after / before) <= 0.52, `seed ${seed}: ${cars(Infinity)} cars at the end for ${(100 * after / before).toFixed(2)}`);
        assert.ok(Math.abs(100 - cars(Infinity) - percent) <= 1, `seed ${seed}: the cars fall by the caption's saving`);

        // The captions, in order: empty roads, the Frank-Wolfe steps, the equilibrium, the tolls, the saving.
        assert.equal(scene.caption(TIMES.aon), 'Frank–Wolfe first routes every driver as if the roads were empty.');
        [TIMES.steps, TIMES.stepped].forEach(times => times.forEach((time, i) => assert.equal(scene.caption(time), `Frank–Wolfe step ${i + 2}: some drivers switch to routes that are faster now.`)));
        assert.equal(scene.caption(TIMES.equilibrium), 'At equilibrium, no driver can save time by switching routes.');
        assert.equal(scene.caption(TIMES.tolls), 'Gold tolls charge each driver for the delay they cause others.');
        assert.ok(!/stroke="#f4ae33"/.test(scene.draw(TIMES.equilibrium)), `seed ${seed}: no gates before the tolls`);
    }
}

/**
 * The Frank-Wolfe steps shown, over 40 rounds, against their caption: "some drivers switch to routes
 * that are faster now". Each state is one step from the one before, toward the routes that are
 * fastest at the current times (an all-or-nothing assignment by the repository's Dijkstra), by the
 * share that minimizes the Beckmann function along the way (bisection). Before each step some
 * drivers are on slower routes (the relative gap is positive), and the step goes at least 1% of the
 * way. The drawing of these states is checked in checkTrafficFigure.
 */
function checkSteps() {
    for (const seed of many(40, i => i + 1)) {
        const { city: { places }, links, trips, steps, shares } = pose(poseTraffic, randomizer(seed)), nodes = places.length;
        const largestFlow = Math.max(...steps.flatMap(x => [...x]));
        assert.equal(shares.length, steps.length - 1, `seed ${seed}: one share for each step shown`);
        for (let k = 1; k < steps.length; k++) {
            const x = steps[k - 1], aim = allOrNothing(nodes, links, trips, links.map((link, a) => bpr(link, x[a])));
            const share = bisect(s => sum(links.map((link, a) => (aim[a] - x[a]) * bpr(link, x[a] + s * (aim[a] - x[a])))), 0, 1);
            links.forEach((_, a) => near(steps[k][a], x[a] + share * (aim[a] - x[a]), 1e-6 * largestFlow, `seed ${seed}: step ${k + 1} on link ${a}`));
            near(shares[k - 1], share, 1e-9, `seed ${seed}: the share of step ${k + 1}`);
            assert.ok(relativeGap(nodes, links, trips, x, bpr) > 1e-6, `seed ${seed}: before step ${k + 1}, some drivers have a faster route`);
            assert.ok(share >= 0.0099, `seed ${seed}: step ${k + 1} goes ${share} of the way, not at least 1%`);
        }
    }
}

/**
 * The conjugate directions are really used: on generated cities, the conjugate and bi-conjugate
 * methods reach the optimum's relative gap of 1e-4 in at most half the iterations of plain Frank-Wolfe.
 */
function checkMethods() {
    const random = randomizer(11);
    many(4, () => {
        const city = makeCity(random), { trips } = makeTrips(random, city, 0.8 + 0.6 * random());
        const network = { nodes: city.places.length, links: linksOf(city.roads), trips };
        const [plain, conjugate, biconjugate] = ['fw', 'cfw', 'bfw'].map(method => assignTraffic(network, { system: true, method, tolerance: 1e-4, most: 20000 }));
        [plain, conjugate, biconjugate].forEach(({ gap }) => assert.ok(gap < 1e-4, 'every method reaches the gap'));
        assert.ok(conjugate.iterations <= plain.iterations / 2, `conjugate: ${conjugate.iterations} iterations, plain: ${plain.iterations}`);
        assert.ok(biconjugate.iterations <= plain.iterations / 2, `bi-conjugate: ${biconjugate.iterations} iterations, plain: ${plain.iterations}`);
    });
}

/** The still of the figure (seed 17): its caption, and its five gold gates across a city with a river. */
function checkStill() {
    const still = opening(figure);
    assert.equal(still.caption(Infinity), 'Tolls cut total travel time by 7%, from 8,740 to 8,100 hours.');
    assert.equal(still.draw(Infinity).match(/stroke="#f4ae33"/g).length, 5, 'the still has five gold gates');
    assert.match(still.backdrop, /stroke="#5a73ac"/, 'the still has a river');
}

export const checks = [checkAssignment, checkCities, checkMethods, checkSteps, checkTrafficFigure, checkStill];
