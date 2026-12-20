// Checks of the hazmat figure, lib/areas/hazmat.js: its least-CVaR routes against every simple path
// of small networks, the stored Albany network, and the captions and alt text against the drawing,
// whose routes are checked against independent answers on the real network.
// _tools/build-sector-figures.mjs and _tools/check-area-figure.mjs run every function in `checks`.

import assert from 'node:assert/strict';
import { albany } from '../../lib/areas/hazmat-map.js';
import { cheapestRoute, figure, hazmatNetwork, leastCvarRoutes } from '../../lib/areas/hazmat.js';
import { EMBER, GOLD, opening, pose, through, WHITE } from '../../lib/sector-drawings.js';
import { distance, randomizer, shortestPaths } from '../../lib/sector-solvers.js';

const RATE = 5e-7;                 // the accident chance per mile, the same on every road of the data
const LEVELS = [1, 1e5, 1e6, 1e7]; // the dial's stops as 1 / (1 - alpha): the average trip, the worst 1 in 10^5, 10^6, 10^7
const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));
const sum = list => list.reduce((a, b) => a + b, 0);
const near = (a, b, gap) => assert.ok(Math.abs(a - b) <= gap, `${a} should equal ${b}`);
const lengthOf = path => sum(path.slice(1).map((p, i) => distance(path[i], p)));

/** CVaR of outcomes {p, c} that exclude one another (no loss otherwise): the average loss in the worst `tail` of probability. */
function tailMean(outcomes, tail) {
    let left = tail, total = 0;
    for (const { p, c } of [...outcomes].sort((a, b) => b.c - a.c)) {
        const take = Math.min(p, left);
        total += take * c;
        left -= take;
    }
    return total / tail;
}

/** Least-CVaR routes of 150 small random networks against all of their simple paths, from the expected value to the least bad worst stretch. */
function checkCvarRoutes() {
    const random = randomizer(7), integer = (low, high) => low + Math.floor(random() * (high - low + 1));
    const trips = [1, 1e4, 3e4, 1e5, 3e5, 1e6, 3e6, 1e7, 1e9];
    for (let graphs = 0; graphs < 150;) {
        const n = integer(5, 9), roads = [], seen = new Set();
        for (let k = 0; k < 2.6 * n; k++) {
            const a = integer(0, n - 1), b = integer(0, n - 1), key = Math.min(a, b) * n + Math.max(a, b);
            if (a !== b && !seen.has(key)) { seen.add(key); roads.push([a, b]); }
        }
        const miles = roads.map(() => integer(1, 120) / 10), people = roads.map(() => (random() < 0.2 ? 5000 : integer(250, 70000))); // with ties
        const network = { places: many(n, () => [0, 0]), links: many(n, () => []), miles, people };
        roads.forEach(([a, b], road) => { network.links[a].push({ to: b, road }); network.links[b].push({ to: a, road }); });
        const paths = [], visited = new Set([0]);
        (function walk(v, path) {
            if (v === n - 1) return void paths.push([...path]);
            for (const { to, road } of network.links[v]) {
                if (!visited.has(to)) { visited.add(to); path.push(road); walk(to, path); path.pop(); visited.delete(to); }
            }
        })(0, []);
        if (paths.length < 3) continue;
        graphs++;
        const outcomes = path => path.map(road => ({ p: RATE * miles[road], c: people[road] }));
        leastCvarRoutes(network, 0, n - 1, trips, RATE).forEach((found, k) => {
            const best = Math.min(...paths.map(path => tailMean(outcomes(path), 1 / trips[k])));
            near(found.cvar, best, 1e-9 * best);                                     // the least CVaR of all routes
            near(tailMean(outcomes(found.roads), 1 / trips[k]), best, 1e-9 * best);  // and the route has it
            assert.deepEqual([found.nodes[0], found.nodes.at(-1), found.nodes.length], [0, n - 1, found.roads.length + 1]);
            let safe = 1; // with exact chances (no accident before), CVaR is lower by at most the chance of an accident
            const exact = found.roads.map(road => { const p = RATE * miles[road] * safe; safe *= 1 - RATE * miles[road]; return { p, c: people[road] }; });
            const gap = 1 - tailMean(exact, 1 / trips[k]) / found.cvar;
            assert.ok(gap > -1e-12 && gap < 1 - safe + 1e-12, `the exact chances change CVaR by ${gap}`);
            if (k === 0) near(found.cvar, Math.min(...paths.map(path => sum(outcomes(path).map(({ p, c }) => p * c)))), 1e-9 * best); // expected value
            const worst = path => Math.max(...path.map(road => people[road]));
            if (trips[k] === 1e9) assert.equal(worst(found.roads), Math.min(...paths.map(worst))); // the least bad worst stretch
        });
    }
}

/** The Albany network as stored: its size and totals, every road drawn at a plausible scale (a road matched to the wrong arc is not), every junction reachable. */
function checkAlbanyNetwork() {
    const network = hazmatNetwork(albany), { places, miles, people, stretches } = network;
    assert.deepEqual([places.length, stretches.length, miles.length, people.length], [90, 149, 149, 149]);
    near(sum(miles), 564.4, 1e-6);
    assert.deepEqual([Math.min(...miles), Math.max(...miles), Math.min(...people), Math.max(...people)], [0.3, 14.4, 250, 69612]);
    const degrees = places.map((_, v) => albany.roads.filter(([a, b]) => a === v || b === v).length);
    assert.deepEqual(many(7, d => degrees.filter(k => k === d).length), [0, 0, 12, 43, 31, 3, 1], 'the degrees of the CSV graph');
    stretches.forEach((path, road) => {
        const scale = lengthOf(path) / miles[road];
        assert.ok(scale > 4.5 && scale < 14, `road ${road} is drawn at ${scale.toFixed(1)} units per mile`);
    });
    for (let v = 1; v < 90; v++) assert.ok(cheapestRoute(network, 0, v, road => miles[road]).miles < Infinity, `junction ${v + 1} is reachable`);
}

/** The roads and junctions of a drawn route, read back from its path: the stretches it follows from the junction where it starts. */
function roadsOf(d, { places, links, stretches }) {
    const points = d.slice(1).split('L').map(point => point.split(' ').map(Number)), same = (p, q) => q && distance(p, q) < 0.01;
    const nodes = [places.findIndex(p => same(p, points[0]))], roads = [];
    assert.ok(nodes[0] >= 0, 'a route starts at a junction');
    for (let i = 0; i < points.length - 1;) {
        const v = nodes.at(-1), next = links[v].find(({ road }) => {
            const line = albany.roads[road][0] === v ? stretches[road] : [...stretches[road]].reverse();
            return line.every((p, j) => same(p, points[i + j]));
        });
        assert.ok(next, 'a route follows the roads of the network');
        roads.push(next.road);
        nodes.push(next.to);
        i += stretches[next.road].length - 1;
    }
    return { roads, nodes };
}

/** Dijkstra's algorithm of sector-solvers.js on Albany with `weight(road)`: the least total from `from` to `to`. */
function leastTotal({ places }, from, to, weight) {
    const links = places.map(() => []);
    albany.roads.forEach(([a, b], road) => {
        const length = weight(road);
        if (length < Infinity) { links[a].push({ to: b, length, path: [] }); links[b].push({ to: a, length, path: [] }); }
    });
    return shortestPaths({ places, links }, from).length[to];
}

/**
 * The least CVaR between two junctions at each level, by Rockafellar and Uryasev's formula with eta at 0
 * or at the people of a road, and a shortest path of sector-solvers.js (not cheapestRoute) for each eta.
 */
function leastCvar(network, from, to, levels) {
    const { miles, people } = network, lines = [];
    for (const eta of [0, ...new Set(people)].sort((a, b) => a - b)) {
        const cost = RATE * leastTotal(network, from, to, road => miles[road] * Math.max(0, people[road] - eta));
        lines.push({ eta, cost });
        if (cost === 0) break;
    }
    return levels.map(trips => Math.min(...lines.map(({ eta, cost }) => eta + trips * cost)));
}

/** The smallest number of people near the worst stretch of any route between two junctions, by adding roads from the least exposed up. */
function leastWorstStretch({ places, people }, from, to) {
    const group = places.map((_, v) => v), find = v => (group[v] === v ? v : (group[v] = find(group[v])));
    for (const road of [...people.keys()].sort((a, b) => people[a] - people[b])) {
        const [a, b] = albany.roads[road];
        group[find(a)] = find(b);
        if (find(from) === find(to)) return people[road];
    }
    return Infinity;
}

/** The distance from a point to the nearest point of a path. */
const toLine = (p, line) => Math.min(...line.slice(1).map((q, i) => {
    const o = line[i], dx = q[0] - o[0], dy = q[1] - o[1], s = Math.min(1, Math.max(0, ((p[0] - o[0]) * dx + (p[1] - o[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(p[0] - o[0] - s * dx, p[1] - o[1] - s * dy);
}));

/** The truck in a drawing: where it stands, and how far its body (the blue box of truckIcon, at 80 percent) stays inside the frame. */
function truckIn(markup) {
    const pattern = /translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\) scale\(0\.8\)/;
    assert.match(markup, pattern, 'one hazmat truck');
    const [x, y, turn] = markup.match(pattern).slice(1).map(Number), cos = Math.cos(turn * Math.PI / 180), sin = Math.sin(turn * Math.PI / 180);
    const corners = [[-15, -9], [15, -9], [15, 9], [-15, 9]].map(([u, v]) => [x + 0.8 * (u * cos - v * sin), y + 0.8 * (u * sin + v * cos)]);
    return { at: [x, y], room: Math.min(...corners.map(([cx, cy]) => Math.min(cx, cy, 480 - cx, 240 - cy))) };
}

/** The largest distance from a point of one route to the other, both ways (Hausdorff), sampled every half unit, so at most 0.25 short. */
function hausdorff(a, b) {
    const samples = line => [line[0], ...line.slice(1).flatMap((q, i) => {
        const steps = Math.ceil(distance(line[i], q) / 0.5);
        return many(steps, k => line[i].map((v, c) => v + (q[c] - v) * (k + 1) / steps));
    })];
    return Math.max(...samples(a).map(p => toLine(p, b)), ...samples(b).map(p => toLine(p, a)));
}

/**
 * The captions and alt text agree with the drawing. Each drawn route is read back from the markup, and
 * the routes are checked against independent answers on the real network: the dashed route is the
 * shortest, and the gold route at each stop of the dial has the least CVaR at that stop's level.
 */
function checkCaptions() {
    const network = hazmatNetwork(albany), { places, miles, people, stretches } = network;
    const roadAt = new Map(stretches.map((line, road) => [through(line), road]));
    const peopleText = value => (Math.round(value / 100) * 100).toLocaleString('en-US');
    const milesOf = roads => sum(roads.map(road => miles[road]));
    const worstOf = roads => Math.max(...roads.map(road => people[road]));
    const outcomes = roads => roads.map(road => ({ p: RATE * miles[road], c: people[road] }));
    const pathOf = d => d.slice(1).split('L').map(point => point.split(' ').map(Number));
    for (const seed of many(10, i => i + 1)) {
        const scene = pose(figure.scenes[0], randomizer(seed));
        const at = time => {
            const markup = scene.draw(time), lines = [...markup.matchAll(/<path d="([^"]+)" fill="none" stroke="([^"]+)" stroke-width="([\d.]+)"([^>]*)\/>/g)]
                .map(([, d, color, width, rest]) => ({ d, color, width: Number(width), dashed: rest.includes('stroke-dasharray') }));
            const gold = width => lines.filter(line => line.color === GOLD && line.width === width).map(line => line.d);
            const ember = lines.filter(line => line.color === EMBER).map(line => roadAt.get(line.d));
            assert.ok(ember.every(road => road !== undefined), 'every EMBER stretch is a whole road');
            return { markup, caption: scene.caption(time), dashed: lines.filter(line => line.color === WHITE && line.dashed).map(line => line.d), gold, ember };
        };

        // Before the dial: the dashed shortest route with its worst stretch in EMBER, and the caption names its people.
        const before = at(1.9);
        assert.equal(before.dashed.length, 1, 'one dashed route');
        const shortest = roadsOf(before.dashed[0], network), [from, to] = [shortest.nodes[0], shortest.nodes.at(-1)];
        near(milesOf(shortest.roads), leastTotal(network, from, to, road => miles[road]), 1e-9);
        assert.match(scene.draw(0), new RegExp(`<circle cx="${places[to][0]}" cy="${places[to][1]}" r="5.5"`), 'the destination ring ends the routes');
        const [worst] = before.ember;
        assert.deepEqual(before.ember, [worst]);
        assert.ok(shortest.roads.includes(worst) && people[worst] === worstOf(shortest.roads), 'EMBER marks the worst stretch of the shortest route');
        assert.equal(before.caption, `Near Albany, NY, the shortest route has ${peopleText(people[worst])} people near one stretch.`);

        // Each stop: the gold route has the least CVaR at the level of the white label and the knob, and the caption names its worst stretch.
        const least = leastCvar(network, from, to, LEVELS);
        const stops = LEVELS.map((trips, k) => {
            const now = at(2 + 1.5 * k + 1.2);
            assert.equal(now.gold(3).length, 1, `one gold route at stop ${k}`);
            const { roads, nodes } = roadsOf(now.gold(3)[0], network);
            assert.deepEqual([nodes[0], nodes.at(-1)], [from, to]);
            near(tailMean(outcomes(roads), 1 / trips), least[k], 1e-9 * least[k]);
            assert.equal(now.ember.length, 1, `one EMBER stretch at stop ${k}`);
            assert.ok(roads.includes(now.ember[0]) && people[now.ember[0]] === worstOf(roads), `EMBER marks the worst stretch of the route at stop ${k}`);
            assert.equal(now.caption, `${k ? `Worst 1 in ${trips.toLocaleString('en-US')} trips` : 'Least risk on average'}: ${peopleText(worstOf(roads))} people near the worst stretch.`);
            const labels = [...now.markup.matchAll(/<text x="[\d.]+" y="([\d.]+)" fill="([^"]+)"/g)];
            assert.deepEqual(labels.filter(([, , fill]) => fill === WHITE).map(([, y]) => Number(y)), [60 + 40 * k + 5.5], 'the white label is the current stop');
            assert.match(now.markup, new RegExp(`<circle cx="282" cy="${60 + 40 * k}" r="6.5" fill="${GOLD}"`), 'the knob is at the current stop');
            return roads;
        });
        // Independent answers at both ends of the dial: the least expected exposure, then the least bad worst stretch and, among those routes, the shortest.
        near(sum(outcomes(stops[0]).map(({ p, c }) => p * c)), RATE * leastTotal(network, from, to, road => miles[road] * people[road]), 1e-9 * least[0]);
        const bottleneck = leastWorstStretch(network, from, to);
        assert.equal(worstOf(stops[3]), bottleneck);
        near(milesOf(stops[3]), leastTotal(network, from, to, road => (people[road] <= bottleneck ? miles[road] : Infinity)), 1e-9);
        // The null rules: caution never makes the worst stretch worse, and the cautious route is clearly safer and not absurdly long.
        [shortest.roads, ...stops].map(worstOf).forEach((value, k, all) => assert.ok(!k || value <= all[k - 1], 'the worst stretch never gets worse'));
        assert.ok(worstOf(stops[3]) <= 0.6 * people[worst] && milesOf(stops[3]) <= 2.5 * milesOf(shortest.roads) && milesOf(stops[3]) >= milesOf(shortest.roads) + 0.5);

        // The finished picture: the truck at the end of the cautious route, which avoids the EMBER stretch of the shortest route.
        const end = at(Infinity);
        assert.equal(end.gold(3).length, 1, 'one gold route at the end');
        assert.deepEqual(roadsOf(end.gold(3)[0], network).roads, stops[3]);
        assert.deepEqual(end.ember, [worst], 'the shortest route\'s worst stretch shows again');
        assert.ok(!stops[3].includes(worst), 'the cautious route avoids it');
        const closing = /^The cautious route adds (\d+\.\d) mi to avoid a stretch with ([\d,]+) people\.$/;
        assert.match(end.caption, closing);
        const [, added, avoided] = end.caption.match(closing);
        near(Number(added), milesOf(stops[3]) - milesOf(shortest.roads), 0.05 + 1e-9);
        assert.equal(avoided, peopleText(people[worst]));
        const parked = truckIn(end.markup), route = pathOf(end.gold(3)[0]), moved = parked.room < 0.02; // moved in from the frame's edge
        assert.ok(toLine(parked.at, route) < (moved ? 8 : 0.02) && distance(parked.at, places[to]) <= (moved ? 27 : 19.01), 'the truck stops on the route, at the destination ring');

        // The alt text: the two routes' miles and people, and how often the best route changes. Shown routes are at
        // least 6 units apart (sampled every 2 units by the scene, so 5.75 here); a stop that brings no visible change
        // keeps a trace within 7 units under the final route.
        const count = text => Number(text.replaceAll(',', ''));
        const summary = /shortest route for a hazmat truck is (\d+\.\d) miles, and ([\d,]+) people.* most cautious route is (\d+\.\d) miles, and ([\d,]+) people/;
        assert.match(scene.alt, summary);
        const [shortMiles, shortPeople, lastMiles, lastPeople] = scene.alt.match(summary).slice(1).map(count);
        near(shortMiles, milesOf(shortest.roads), 0.05 + 1e-9);
        near(lastMiles, milesOf(stops[3]), 0.05 + 1e-9);
        assert.deepEqual([shortPeople, lastPeople], [people[worst], worstOf(stops[3])].map(value => Math.round(value / 100) * 100));
        assert.match(scene.alt, /the best route changes (twice|three times)\./);
        const changes = ['once', 'twice', 'three times'].indexOf(scene.alt.match(/the best route changes (twice|three times)\./)[1]) + 1;
        const traces = end.gold(1.3).map(pathOf);
        end.gold(1.3).forEach((d, i) => {
            const { nodes } = roadsOf(d, network);
            assert.deepEqual([nodes[0], nodes.at(-1)], [from, to]);
            traces.slice(0, i).forEach(other => assert.ok(hausdorff(traces[i], other) > 5.74, 'traces of shown routes look different'));
        });
        assert.ok([traces.length, traces.length - 1].includes(changes), `${changes} changes and ${traces.length} traces`);
        if (changes === traces.length) traces.forEach(trace => assert.ok(hausdorff(trace, route) > 5.74, 'the last stop brings a new route'));
        else assert.ok(hausdorff(traces.at(-1), route) < 7, 'the last trace lies under the final route');
    }
}

/** The truck waits at the origin, drives and parks without leaving the frame, also at the four junctions within 10 units of its edge. */
function checkTruck() {
    // Seeds 13, 69 and 81 start next to the bottom, left and top edges; seeds 31 and 46 end next to the top and left edges.
    for (const seed of [1, 2, 13, 31, 46, 69, 81]) {
        const scene = pose(figure.scenes[0], randomizer(seed)), start = scene.draw(0);
        const [x, y] = start.match(/<rect x="([-\d.]+)" y="([-\d.]+)" width="12"/).slice(1).map(Number), origin = [x + 6, y + 6];
        if ([13, 69, 81].includes(seed)) assert.ok(truckIn(start).room < 0.02, `seed ${seed} starts next to the frame's edge`);
        for (const time of [...many(110, i => i / 10), Infinity]) {
            const truck = truckIn(scene.draw(time));
            assert.ok(truck.room > -0.02, `seed ${seed}: the truck leaves the frame at ${time} s`);
            if (time < 8) assert.ok(distance(truck.at, origin) < (truck.room < 0.02 ? 8 : 0.02), `seed ${seed}: the truck waits at the origin`);
        }
    }
}

/** The still, seed 4: its captions, its cautious route over the network's northern tip (junction 76), and two changes of route. */
function checkStill() {
    const still = opening(figure);
    assert.equal(still.caption(0), 'Near Albany, NY, the shortest route has 60,700 people near one stretch.');
    assert.equal(still.caption(Infinity), 'The cautious route adds 12.9 mi to avoid a stretch with 60,700 people.');
    assert.match(still.draw(Infinity), /<path d="M[^"]*L151\.9 6L[^"]*" fill="none" stroke="#f4ae33" stroke-width="3"/, 'the gold route passes junction 76, at the top of the map');
    assert.match(still.alt, /the best route changes twice\./);
}

export const checks = [checkCvarRoutes, checkAlbanyNetwork, checkCaptions, checkTruck, checkStill];
