// Checks of the hazmat figure, lib/areas/hazmat.js: its least-CVaR routes against every simple path
// of small networks, the stored Albany network, the captions and alt text against the drawing, whose
// routes are checked against independent answers on the real network, the count of route changes
// against what a viewer sees, and the truck.
// _tools/build-sector-figures.mjs and _tools/check-area-figure.mjs run every function in `checks`.

import assert from 'node:assert/strict';
import { albany } from '../../lib/areas/hazmat-map.js';
import { cheapestRoute, figure, hazmatNetwork, leastCvarRoutes, shownRoutes } from '../../lib/areas/hazmat.js';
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

/** A path's points, from its `d` attribute. */
const pathOf = d => d.slice(1).split('L').map(point => point.split(' ').map(Number));

/** The gold paths of a drawing with the stroke width given: 3 for the route of the current stop, 1.3 for traces of earlier ones. */
const goldPaths = (markup, width) => [...markup.matchAll(/<path d="([^"]+)" fill="none" stroke="([^"]+)" stroke-width="([\d.]+)"/g)]
    .filter(([, , color, stroke]) => color === GOLD && Number(stroke) === width).map(([, d]) => pathOf(d));

/** The distance from a point to the nearest point of a path. */
function toLine(p, line) {
    let least = Infinity;
    for (let i = 1; i < line.length; i++) {
        const o = line[i - 1], q = line[i], dx = q[0] - o[0], dy = q[1] - o[1];
        const s = Math.min(1, Math.max(0, ((p[0] - o[0]) * dx + (p[1] - o[1]) * dy) / (dx * dx + dy * dy || 1)));
        least = Math.min(least, Math.hypot(p[0] - o[0] - s * dx, p[1] - o[1] - s * dy));
    }
    return least;
}

/** The truck in a drawing: where it stands, and how far its body (the blue box of truckIcon, at 80 percent) stays inside the frame. */
function truckIn(markup) {
    const pattern = /translate\(([-\d.]+) ([-\d.]+)\) rotate\(([-\d.]+)\) scale\(0\.8\)/;
    assert.match(markup, pattern, 'one hazmat truck');
    const [x, y, turn] = markup.match(pattern).slice(1).map(Number), cos = Math.cos(turn * Math.PI / 180), sin = Math.sin(turn * Math.PI / 180);
    const corners = [[-15, -9], [15, -9], [15, 9], [-15, 9]].map(([u, v]) => [x + 0.8 * (u * cos - v * sin), y + 0.8 * (u * sin + v * cos)]);
    return { at: [x, y], room: Math.min(...corners.map(([cx, cy]) => Math.min(cx, cy, 480 - cx, 240 - cy))) };
}

/** The points of a path every half unit or closer, its corners included. */
function samples(line) {
    const out = [line[0]];
    for (let i = 1; i < line.length; i++) {
        const o = line[i - 1], q = line[i], steps = Math.ceil(distance(o, q) / 0.5);
        for (let k = 1; k <= steps; k++) out.push([o[0] + (q[0] - o[0]) * k / steps, o[1] + (q[1] - o[1]) * k / steps]);
    }
    return out;
}

/**
 * The largest distance from a point of one route to the other, both ways (Hausdorff), sampled every half unit, so
 * at most 0.25 short. It stops as soon as the distance passes `enough`.
 */
function hausdorff(a, b, enough = Infinity) {
    let far = 0;
    for (const [one, other] of [[a, b], [b, a]]) for (const p of samples(one)) if ((far = Math.max(far, toLine(p, other))) > enough) return far;
    return far;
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
    const tenths = text => Math.round(Number(text) * 10);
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

        // The finished picture: the cautious route, which avoids the EMBER stretch of the shortest route, and the
        // traces of earlier routes, each a route between the same two junctions.
        const end = at(Infinity);
        assert.equal(end.gold(3).length, 1, 'one gold route at the end');
        assert.deepEqual(roadsOf(end.gold(3)[0], network).roads, stops[3]);
        assert.deepEqual(end.ember, [worst], 'the shortest route\'s worst stretch shows again');
        assert.ok(!stops[3].includes(worst), 'the cautious route avoids it');
        for (const d of end.gold(1.3)) {
            const { nodes } = roadsOf(d, network);
            assert.deepEqual([nodes[0], nodes.at(-1)], [from, to], 'a trace is a route of the trip');
        }

        // The alt text: both routes' miles, as their roads add up, and their people. The closing caption adds the
        // difference of those two totals, so that a reader who subtracts them gets the same number.
        const summary = /shortest route for a hazmat truck is (\d+\.\d) miles, and ([\d,]+) people.* most cautious route is (\d+\.\d) miles, and ([\d,]+) people/;
        assert.match(scene.alt, summary);
        const [shortMiles, shortPeople, lastMiles, lastPeople] = scene.alt.match(summary).slice(1);
        assert.deepEqual([shortMiles, lastMiles], [milesOf(shortest.roads), milesOf(stops[3])].map(value => value.toFixed(1)));
        assert.deepEqual([shortPeople, lastPeople], [people[worst], worstOf(stops[3])].map(peopleText));
        assert.equal(end.caption, `The cautious route adds ${((tenths(lastMiles) - tenths(shortMiles)) / 10).toFixed(1)}\u00a0mi to avoid a stretch with ${shortPeople} people.`);
    }
}

/**
 * The rule behind the alt text's count of route changes, on straight routes as far apart as their heights: a
 * route 6 units from the last one shown looks new, even if it leaves it only at its end, and a shown route that
 * comes back within 6 units of one shown two or more stops before is refused.
 */
function checkShownRule() {
    const line = y => [[20, y], [200, y]], bent = y => [[20, 100], [180, 100], [200, y]]; // `bent` leaves line(100) only at its end
    const shown = (...routes) => shownRoutes([line(0), ...routes.map(route => (typeof route === 'number' ? line(route) : route))]);
    assert.deepEqual(shown(100, 105.9, 94.1, 100), [1], 'routes within 6 units of the last one shown look the same');
    assert.deepEqual(shown(100, 106.1, 112.2, 118.3), [1, 2, 3, 4], 'routes 6 units from the last one shown look new');
    assert.deepEqual([shown(100, bent(106.1)), shown(100, bent(105.9))], [[1, 2], [1]], 'a route that leaves only at its end');
    assert.deepEqual([shown(100, 110, 103.9), shown(100, 110, 94.1)], [null, null], 'a route that comes back within 6 units');
    assert.deepEqual(shown(100, 110, 93.9), [1, 2, 3], 'a route 6 units from the one shown two stops before');
}

/**
 * The alt text's count of route changes against what a viewer sees, over 120 rounds of one seed. After the first
 * stop of the dial, a route counted as new is apart from every earlier route still shown as a trace (more than 5.74
 * units here, sampled every half unit; the scene asks for 6, sampled every 2 units), and a route not counted lies over
 * the last one shown (less than 7 units). A stop counts as new when the next stop has one more trace, or for the
 * last stop by the alt text.
 */
function checkShownRoutes() {
    const random = randomizer(1), counts = { once: 1, twice: 2, 'three times': 3 };
    for (let round = 0; round < 120; round++) {
        const scene = pose(figure.scenes[0], random), changes = counts[scene.alt.match(/the best route changes (once|twice|three times)\./)?.[1]];
        assert.ok(changes >= 2, `round ${round}: the alt text should count two or three changes of route, as the null rules ask`);
        const stops = [1, 2, 3].map(k => { // stop k with its route grown and the earlier ones faded to traces
            const markup = scene.draw(2 + 1.5 * k + 1.2);
            return { traces: goldPaths(markup, 1.3), route: goldPaths(markup, 3)[0] };
        });
        assert.equal(stops[0].traces.length, 1, `round ${round}: the first route stays as a trace`);
        stops.forEach(({ traces, route }, i) => {
            const counted = i < 2 ? stops[i + 1].traces.length - traces.length : changes + 1 - traces.length;
            assert.ok(counted === 0 || counted === 1, `round ${round}: ${changes} changes in the alt text, ${traces.length} traces at stop ${i + 1}`);
            if (counted) traces.forEach(trace => assert.ok(hausdorff(trace, route, 5.74) > 5.74, `round ${round}: stop ${i + 1} counts a change that a viewer cannot see`));
            else assert.ok(hausdorff(traces.at(-1), route, 7) < 7, `round ${round}: stop ${i + 1} shows a change that the alt text does not count`);
        });
    }
}

// The most the truck is moved in from the frame's edge: 7.58 units over all 1,057 trips and every moment, found from
// the routes' corners (in the trip from junction 55 to 66, at a road point on the left edge), plus room for rounding.
const MOVED = 7.6;

/**
 * The truck waits at the origin, drives along the cautious route and parks at the destination ring, inside the frame.
 * Where its body would cross the frame's edge it is moved in, by less than MOVED units; everywhere else it is on its
 * route. Seeds 1 to 50, plus 69 and 81, which start next to the left and top edges.
 */
function checkTruck() {
    const moved = { waiting: 0, driving: 0, parked: 0 };
    for (const seed of [...many(50, i => i + 1), 69, 81]) {
        const scene = pose(figure.scenes[0], randomizer(seed)), end = scene.draw(Infinity), [route] = goldPaths(end, 3);
        const [x, y] = end.match(/<rect x="([-\d.]+)" y="([-\d.]+)" width="12"/).slice(1).map(Number), origin = [x + 6, y + 6];
        const ring = end.match(/<circle cx="([-\d.]+)" cy="([-\d.]+)" r="5.5"/).slice(1).map(Number);
        for (const time of [0, 7.9, ...many(53, i => 8 + i / 20), Infinity]) { // waiting, then driving every 0.05 s until 10.6 s, then parked
            const truck = truckIn(scene.draw(time)), edge = truck.room < 0.02, phase = time < 8 ? 'waiting' : time < Infinity ? 'driving' : 'parked';
            assert.ok(truck.room > -0.02, `seed ${seed}: the truck leaves the frame at ${time} s`);
            const off = time < 8 ? distance(truck.at, origin) : toLine(truck.at, route);
            assert.ok(off < (edge ? MOVED : 0.02), `seed ${seed}: the truck is ${off.toFixed(2)} units off its ${time < 8 ? 'origin' : 'route'} at ${time} s`);
            if (phase === 'parked') assert.ok(distance(truck.at, ring) <= 19.01 + (edge ? MOVED : 0), `seed ${seed}: the truck parks at the destination ring`);
            if (edge) moved[phase]++;
        }
    }
    assert.ok(moved.waiting && moved.driving && moved.parked, `the truck is moved in while it waits, drives and parks: ${JSON.stringify(moved)}`);
}

/** The still, seed 4: its captions, its cautious route over the network's northern tip (junction 76), and two changes of route. */
function checkStill() {
    const still = opening(figure);
    assert.equal(still.caption(0), 'Near Albany, NY, the shortest route has 60,700 people near one stretch.');
    assert.equal(still.caption(Infinity), 'The cautious route adds 12.9\u00a0mi to avoid a stretch with 60,700 people.');
    assert.match(still.draw(Infinity), /<path d="M[^"]*L151\.9 6L[^"]*" fill="none" stroke="#f4ae33" stroke-width="3"/, 'the gold route passes junction 76, at the top of the map');
    assert.match(still.alt, /the best route changes twice\./);
}

export const checks = [checkCvarRoutes, checkAlbanyNetwork, checkCaptions, checkShownRule, checkShownRoutes, checkTruck, checkStill];
