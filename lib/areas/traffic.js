// Traffic Networks and Equilibrium: drivers who choose their own routes, and congestion tolls
// that make the traffic they produce efficient.
//
// Follows the lab's work on network equilibrium and congestion pricing: Friesz, Kwon and
// Mookherjee (2007), A computable theory of dynamic congestion pricing; Takalloo and Kwon (2020),
// On the price of satisficing in network user equilibria; and the Frank-Wolfe methods of the
// lab's TrafficAssignment.jl. Every round generates a ring-and-radial city with local streets and
// a morning commute. The figure shows the first steps of plain Frank-Wolfe; the bi-conjugate
// Frank-Wolfe method (Mitradjieva and Lindberg 2013, TrafficAssignment.jl's :bfw) then finds the
// user equilibrium, where no driver can save time by switching routes, and the system optimum,
// whose marginal-cost tolls make it the equilibrium. The figure ends with the tolls and the saving
// in total travel time.
//
// Simplified: the model is static, one rush hour of steady flows with BPR travel times and fixed
// demand, where the papers follow traffic within and between days; drivers are perfectly rational
// instead of satisficing; every road with traffic carries its first-best toll; the city is simulated.

import { along, BLUE, clamp, dot, eased, EMBER, GOLD, integer, lengthOf, MIST, RIVER, short, smooth, square, stroke, sum, through, WHITE } from '../sector-drawings.js';
import { distance } from '../sector-solvers.js';

/* ---------------------------------------- Traffic assignment by Frank-Wolfe */

/**
 * Link flows of the user equilibrium or, with `system`, of the system optimum, by Frank-Wolfe with
 * exact line search. Link costs are BPR times t0 (1 + 0.15 (x/c)^4) plus `tolls`. The equilibrium
 * minimizes the Beckmann function; the optimum minimizes total travel time, whose gradient is the
 * marginal cost t0 (1 + 0.75 (x/c)^4), so one method solves both.
 *
 * network: { nodes, links: [{ from, to, time, capacity }], trips: [{ from, to, amount }] }, with
 *   free-flow times in minutes, capacities and amounts in vehicles per hour.
 * options:
 *   method     'fw' plain, 'cfw' conjugate or 'bfw' bi-conjugate directions (Mitradjieva and
 *              Lindberg 2013), as named in TrafficAssignment.jl
 *   tolerance  stop when the relative gap is below this
 *   most       the most iterations
 *   see(k, flows, gap)  called at every iteration, before its step
 *   moved(k, share)     called after the step of iteration k, with the share of the way to its target
 * Returns { flows, gap, iterations }, where `gap` is the relative gap of the returned flows.
 */
export function assignTraffic({ nodes, links, trips }, { system = false, tolls = null, method = 'fw', tolerance = 1e-4, most = 3000, see = () => {}, moved = () => {} } = {}) {
    const m = links.length, power = system ? 0.75 : 0.15;
    const tail = Int32Array.from(links, link => link.from), head = Int32Array.from(links, link => link.to);
    // The cost of link a at flow x is base[a] + steep[a] x^4, and its derivative 4 steep[a] x^3.
    const base = Float64Array.from(links, (link, a) => link.time + (tolls ? tolls[a] : 0));
    const steep = Float64Array.from(links, link => link.time * power / link.capacity ** 4);
    // The links out of each place, as compressed rows.
    const first = new Int32Array(nodes + 1), order = new Int32Array(m);
    for (let a = 0; a < m; a++) first[tail[a] + 1]++;
    for (let v = 0; v < nodes; v++) first[v + 1] += first[v];
    const fill = first.slice(0, nodes);
    for (let a = 0; a < m; a++) order[fill[tail[a]]++] = a;
    // Trips grouped by origin, so that Dijkstra runs once per origin: the trips from origin o are
    // the entries from start[o] up to start[o + 1] of `targets` and `amounts`.
    const groups = new Map();
    for (const { from, to, amount } of trips) {
        if (!(amount > 0)) continue;
        if (!groups.has(from)) groups.set(from, []);
        groups.get(from).push([to, amount]);
    }
    const origins = Int32Array.from(groups.keys()), start = new Int32Array(origins.length + 1);
    [...groups.values()].forEach((list, o) => { start[o + 1] = start[o] + list.length; });
    const targets = Int32Array.from([...groups.values()].flat(), ([to]) => to), amounts = Float64Array.from([...groups.values()].flat(), ([, amount]) => amount);

    const length = new Float64Array(nodes), via = new Int32Array(nodes), done = new Uint8Array(nodes);
    const heapPlace = new Int32Array(m + 1), heapLength = new Float64Array(m + 1);
    /** All or nothing: every trip on a fastest route for the link costs. Writes the flows into `into` and returns their cost. */
    function allOrNothing(cost, into) {
        into.fill(0);
        let total = 0;
        for (let o = 0; o < origins.length; o++) {
            const origin = origins[o];
            // Dijkstra with a binary heap. A place can be in the heap more than once; only its first visit counts.
            length.fill(Infinity);
            done.fill(0);
            length[origin] = 0;
            heapPlace[0] = origin;
            heapLength[0] = 0;
            let size = 1;
            while (size) {
                // Take the nearest place off the heap, and sift the heap's last entry down from the top.
                const v = heapPlace[0], reached = heapLength[0], movedPlace = heapPlace[--size], movedLength = heapLength[size];
                let i = 0;
                for (let child = 1; child < size; child = 2 * i + 1) {
                    if (child + 1 < size && heapLength[child + 1] < heapLength[child]) child++;
                    if (heapLength[child] >= movedLength) break;
                    heapPlace[i] = heapPlace[child];
                    heapLength[i] = heapLength[child];
                    i = child;
                }
                heapPlace[i] = movedPlace;
                heapLength[i] = movedLength;
                if (done[v]) continue;
                done[v] = 1;
                for (let k = first[v]; k < first[v + 1]; k++) {
                    const a = order[k], w = head[a], next = reached + cost[a];
                    if (next >= length[w]) continue;
                    length[w] = next;
                    via[w] = a;
                    let j = size++;
                    while (j > 0 && heapLength[(j - 1) >> 1] > next) {
                        heapPlace[j] = heapPlace[(j - 1) >> 1];
                        heapLength[j] = heapLength[(j - 1) >> 1];
                        j = (j - 1) >> 1;
                    }
                    heapPlace[j] = w;
                    heapLength[j] = next;
                }
            }
            for (let t = start[o]; t < start[o + 1]; t++) {
                const to = targets[t], amount = amounts[t];
                total += amount * length[to];
                for (let v = to; v !== origin; v = tail[via[v]]) into[via[v]] += amount;
            }
        }
        return total;
    }

    const flows = new Float64Array(m), target = new Float64Array(m), cost = new Float64Array(m), curve = new Float64Array(m);
    // The points that the last two steps aimed at, for conjugate directions, and the last step size.
    let aim = new Float64Array(m), older = new Float64Array(m), conjugate = 0, last = 0, gap = Infinity, iterations = 0;
    allOrNothing(base, flows);
    for (let k = 1; k <= most; k++) {
        iterations = k;
        let spent = 0;
        for (let a = 0; a < m; a++) {
            const x2 = flows[a] * flows[a];
            cost[a] = base[a] + steep[a] * x2 * x2;
            spent += cost[a] * flows[a];
        }
        gap = (spent - allOrNothing(cost, target)) / spent;
        see(k, flows, gap);
        if (gap < tolerance || k === most) break;
        if (method !== 'fw' && conjugate) {
            for (let a = 0; a < m; a++) { const x = flows[a]; curve[a] = 4 * steep[a] * x * x * x; }
            if (method === 'cfw' || conjugate === 1) mixConjugate(target, aim, flows, curve);
            else mixBiconjugate(target, aim, older, flows, curve, last);
        }
        // Exact line search. The slope of the objective along the direction d, sum of d (base + steep (x + s d)^4),
        // is a quartic in the step s that increases; bisect for its root.
        let c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0;
        for (let a = 0; a < m; a++) {
            const d = target[a] - flows[a];
            if (!d) continue;
            const x = flows[a], q = steep[a] * d * d;
            c0 += d * cost[a];
            c1 += 4 * q * x * x * x;
            c2 += 6 * q * x * x * d;
            c3 += 4 * q * x * d * d;
            c4 += q * d * d * d;
        }
        const slope = s => c0 + s * (c1 + s * (c2 + s * (c3 + s * c4)));
        let low = 0, high = 1;
        if (slope(1) <= 0) low = 1;
        else for (let i = 0; i < 40; i++) { const middle = (low + high) / 2; if (slope(middle) > 0) high = middle; else low = middle; }
        for (let a = 0; a < m; a++) flows[a] += low * (target[a] - flows[a]);
        moved(k, low);
        // After a step of nothing or of everything, the next direction starts plain again.
        last = low;
        if (method === 'fw' || low < 1e-9 || low > 1 - 1e-6) conjugate = 0;
        else {
            [aim, older] = [older, aim];
            aim.set(target);
            conjugate++;
        }
    }
    return { flows, gap, iterations };
}

/** Conjugate direction: mix the new target y with the previous one so the direction is conjugate to the last under the Hessian. */
function mixConjugate(y, aim, x, curve) {
    let top = 0, bottom = 0;
    for (let a = 0; a < y.length; a++) {
        const back = aim[a] - x[a], ahead = y[a] - x[a];
        top += back * curve[a] * ahead;
        bottom += back * curve[a] * (ahead - back);
    }
    // The clip below 1 restarts a stalled method; without it, it stalled near a gap of 1e-3.
    const alpha = bottom ? clamp(top / bottom, 0, 0.99) : 0;
    if (Number.isFinite(alpha) && alpha > 0) for (let a = 0; a < y.length; a++) y[a] = alpha * aim[a] + (1 - alpha) * y[a];
}

/** Bi-conjugate direction: a mix of the new target y and the last two targets, conjugate to both previous directions. */
function mixBiconjugate(y, aim, older, x, curve, step) {
    let n1 = 0, d1 = 0, n2 = 0, d2 = 0;
    for (let a = 0; a < y.length; a++) {
        const ahead = y[a] - x[a], back = aim[a] - x[a], blend = step * aim[a] - x[a] + (1 - step) * older[a];
        n2 += blend * curve[a] * ahead;
        d2 += blend * curve[a] * (older[a] - aim[a]);
        n1 += back * curve[a] * ahead;
        d1 += back * curve[a] * back;
    }
    const mu = Math.max(0, d2 ? -n2 / d2 : 0), nu = Math.max(0, (d1 ? -n1 / d1 : 0) + mu * step / (1 - step));
    const b0 = 1 / (1 + mu + nu);
    if (!Number.isFinite(b0 * mu * nu)) return;
    for (let a = 0; a < y.length; a++) y[a] = b0 * (y[a] + nu * aim[a] + mu * older[a]);
}

/** BPR travel time in minutes, total travel time in vehicle-minutes per hour, and marginal-cost tolls x t'(x). */
export const travelTime = ({ time, capacity }, x) => time * (1 + 0.15 * (x / capacity) ** 4);
export const totalTime = (links, flows) => sum(links.map((link, a) => flows[a] * travelTime(link, flows[a])));
export const tollsFor = (links, flows) => links.map(({ time, capacity }, a) => 0.6 * time * (flows[a] / capacity) ** 4);

/* ---------------------------------------- A generated city and its morning commute */

const KM = 0.06; // kilometers per drawing unit: the frame is 28.8 km wide
/** Road classes: speed in km/h, and capacity per direction in vehicles per hour. */
const ROADS = {
    downtown: { speed: 45, capacity: [1600, 2000] }, // the avenues inside the inner ring
    avenue: { speed: 50, capacity: [1800, 2400] },
    ring: { speed: 40, capacity: [1400, 1800] }, // the inner ring road
    outer: { speed: 50, capacity: [3200, 4000] }, // the outer ring road, two more lanes
    street: { speed: 30, capacity: [700, 900] } // a local street
};
const TAU = 2 * Math.PI, CENTER = [240, 122], RADIUS = 98;

/** A point of the city at rho (0 downtown, 1 the farthest suburb) and angle theta. The rings widen outward to fill the frame. */
const at = (rho, theta) => [CENTER[0] + RADIUS * rho * Math.cos(theta) * (1.25 + 0.85 * rho * rho), CENTER[1] + RADIUS * rho * Math.sin(theta)];

/** Do the segments pq and uv cross, rather than touch at an end? */
function cross(p, q, u, v) {
    const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    return side(u, v, p) * side(u, v, q) < -1e-9 && side(p, q, u) * side(p, q, v) < -1e-9;
}
/** The box around a path, as [left, top, right, bottom]. */
function boxOf(path) {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const [x, y] of path) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
    }
    return [left, top, right, bottom];
}
/** Do two paths cross? Paths whose boxes are apart cannot, which saves most of the work. */
function crosses(a, b, box = boxOf(a)) {
    const other = boxOf(b);
    if (box[0] > other[2] || other[0] > box[2] || box[1] > other[3] || other[1] > box[3]) return false;
    return a.slice(1).some((p, i) => b.slice(1).some((q, j) => cross(a[i], p, b[j], q)));
}

/** A quadratic Bezier curve from p to q through the pull of `control`, as 7 points. */
const curved = (p, control, q) => Array.from({ length: 7 }, (_, s) => {
    const t = s / 6, w = [(1 - t) ** 2, 2 * t * (1 - t), t * t];
    return [0, 1].map(c => w[0] * p[c] + w[1] * control[c] + w[2] * q[c]);
});

/** The distance from a point to a polyline. */
function away(p, line) {
    let best = Infinity;
    for (let i = 1; i < line.length; i++) {
        const [r, q] = [line[i - 1], line[i]], dx = q[0] - r[0], dy = q[1] - r[1];
        const t = clamp(((p[0] - r[0]) * dx + (p[1] - r[1]) * dy) / (dx * dx + dy * dy));
        best = Math.min(best, distance(p, [r[0] + t * dx, r[1] + t * dy]));
    }
    return best;
}

/** A river across the frame near downtown, or null if it would run through a town or a junction. */
function riverThrough(random, places, zones) {
    const turn = (random() - 0.5) * 0.7, side = random() < 0.5 ? -1 : 1, offset = side * (18 + 26 * random());
    const wave = 8 + 10 * random(), phase = TAU * random(), u = [Math.cos(turn), Math.sin(turn)], n = [-u[1], u[0]], points = [];
    for (let s = -300; s <= 300; s += 15) {
        const d = offset + wave * Math.sin(s / 70 + phase);
        points.push([CENTER[0] + s * u[0] + d * n[0], CENTER[1] + s * u[1] + d * n[1]]);
    }
    // Towns and downtown stay dry; a junction may sit on a bridge, but not in the middle of the river.
    return places.every((p, i) => away(p, points) > (i === 0 || zones.includes(i) ? 12 : 5)) ? points : null;
}

/**
 * A ring-and-radial city: { places, roads: [{ ends: [i, j], path, kind, capacity, time }], zones, river }.
 * Place 0 is downtown; every spoke has a junction on each ring and a suburb (zone) at its end.
 * Local streets join the avenues and ring roads at junctions of their own, and no two roads cross
 * between junctions, so every road drawn is a road of the model. Free-flow times come from the
 * drawn lengths, so the model and the picture agree.
 */
export function makeCity(random) {
    const spokes = integer(random, 6, 9), turn = random() * TAU;
    const angles = Array.from({ length: spokes }, (_, k) => turn + TAU * (k + 0.5 * (random() - 0.5)) / spokes);
    const places = [[...CENTER]], roads = [];
    const add = (i, j, kind, path, capacity) => {
        const [low, high] = ROADS[kind].capacity;
        roads.push({ ends: [i, j], kind, path, capacity: capacity ?? 50 * Math.round((low + (high - low) * random()) / 50) });
        return roads.length - 1;
    };
    const node = (rho, theta) => { places.push(at(rho, theta)); return { node: places.length - 1, rho, theta }; };
    const rings = [0.3 + 0.07 * random(), 0.62 + 0.08 * random()].map(rho => angles.map(theta => node(rho * (1 + 0.06 * (random() - 0.5)), theta)));
    const zones = angles.map(theta => node(0.94 + 0.06 * random(), theta));
    // Spokes run from downtown through both rings to a suburb. A slight bend makes them look drawn.
    const avenues = angles.map((theta, k) => {
        const chain = [{ node: 0, rho: 0, theta }, rings[0][k], rings[1][k], zones[k]];
        return chain.slice(1).map((b, s) => {
            const a = chain[s], bend = at((a.rho + b.rho) / 2 + 0.015 * (random() - 0.5), theta + 0.04 * (random() - 0.5));
            return add(a.node, b.node, s ? 'avenue' : 'downtown', [places[a.node], bend, places[b.node]]);
        });
    });
    // Ring roads follow their ellipse between neighboring spokes.
    const arcs = rings.map((ring, level) => ring.map((a, k) => {
        const b = ring[(k + 1) % spokes], to = b.theta < a.theta ? b.theta + TAU : b.theta, path = [];
        for (let s = 0; s <= 6; s++) path.push(s === 0 ? places[a.node] : s === 6 ? places[b.node] : at(a.rho + (b.rho - a.rho) * s / 6, a.theta + (to - a.theta) * s / 6));
        return add(a.node, b.node, level ? 'outer' : 'ring', path);
    }));
    // Bypass streets from some suburbs to the outer ring at a neighboring spoke, curving outward.
    angles.forEach((_, k) => {
        if (random() > 0.6) return;
        const j = (k + (random() < 0.5 ? 1 : spokes - 1)) % spokes, a = zones[k], b = rings[1][j];
        const middle = at((a.rho + b.rho) / 2 + 0.06, (a.theta + b.theta + (Math.abs(a.theta - b.theta) > Math.PI ? TAU : 0)) / 2);
        const path = curved(places[a.node], middle, places[b.node]), box = boxOf(path);
        if (lengthOf(path) <= 130 && !roads.some(road => crosses(path, road.path, box))) add(a.node, b.node, 'street', path);
    });
    // A river for character, if one fits between the towns; otherwise the city has none.
    let river = null;
    for (let tries = 0; tries < 6 && !river; tries++) river = riverThrough(random, places, zones.map(z => z.node));
    // Local streets between neighboring spokes. Each joins two roads around its block at new junctions,
    // which split those roads in two. A road that streets may join keeps its whole path and its pieces.
    const lines = new Map();
    const lineOf = r => lines.get(r) ?? lines.set(r, { path: roads[r].path, pieces: [r] }).get(r);
    // A junction keeps 12 units from other junctions, and 26 from a town, so that the piece of road
    // next to a town is long enough to carry a toll gate clear of the town.
    const towns = new Set(zones.map(z => z.node));
    /** The point at the share `f` of a road's whole length, if it keeps clear of the places already there and of the river. */
    function spot(r, f) {
        const line = lineOf(r), point = along(line.path, f * lengthOf(line.path)).at(-1);
        if (places.some((p, i) => distance(p, point) < (towns.has(i) ? 26 : 12)) || (river && away(point, river) <= 5)) return null;
        return { line, at: f * lengthOf(line.path), point };
    }
    /** Splits the piece of a road that holds the spot, at a new junction there, and returns the junction. */
    function join({ line, at: where }) {
        let offset = 0, k = 0;
        while (offset + lengthOf(roads[line.pieces[k]].path) < where) offset += lengthOf(roads[line.pieces[k++]].path);
        const piece = roads[line.pieces[k]], [before, after] = splitPath(piece.path, where - offset), junction = places.length;
        places.push(before.at(-1));
        const [, end] = piece.ends;
        Object.assign(piece, { ends: [piece.ends[0], junction], path: before });
        line.pieces.splice(k + 1, 0, add(junction, end, piece.kind, after, piece.capacity));
        return junction;
    }
    for (let tries = 0, made = 0; tries < 40 * spokes && made < 2 * spokes; tries++) {
        const k = Math.floor(random() * spokes), j = (k + 1) % spokes, kind = random(), share = () => 0.2 + 0.6 * random();
        const ends = kind < 0.2 ? [spot(arcs[0][k], share()), spot(arcs[1][k], share())] // between the rings, across them
            : kind < 0.35 ? [spot(arcs[1][k], share()), spot(avenues[random() < 0.5 ? k : j][2], share())] // out from the outer ring
                : kind < 0.6 ? [spot(avenues[k][1], share()), spot(avenues[j][1], share())] // between the rings, along them
                    : [spot(avenues[k][2], share()), spot(avenues[j][2], share())]; // outside the outer ring
        if (!ends[0] || !ends[1] || ends[0].line === ends[1].line) continue;
        const [p, q] = ends.map(end => end.point), chord = distance(p, q);
        if (chord < 18) continue;
        // Bow mostly away from downtown, by up to a quarter of the street's span.
        const middle = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], normal = [(p[1] - q[1]) / chord, (q[0] - p[0]) / chord];
        const outward = Math.sign((middle[0] - CENTER[0]) * normal[0] + (middle[1] - CENTER[1]) * normal[1]) || 1;
        const bow = outward * (random() - 0.3) * 0.25 * chord, path = curved(p, [middle[0] + bow * normal[0], middle[1] + bow * normal[1]], q), box = boxOf(path);
        if (lengthOf(path) > 110 || roads.some(road => crosses(path, road.path, box))) continue;
        const [a, b] = ends.map(join);
        [path[0], path[6]] = [places[a], places[b]];
        add(a, b, 'street', path);
        made++;
    }
    for (const road of roads) road.time = 60 * lengthOf(road.path) * KM / ROADS[road.kind].speed; // minutes at free flow
    return { places, roads, zones: zones.map(z => z.node), river };
}

/** A path cut at length `s`, inside it, into the part before and the part after, which share the point there. */
function splitPath(path, s) {
    const before = along(path, s), point = before.at(-1);
    return [before, [point, ...path.slice(before.length - 1)]];
}

/** Every road as two directed links: link 2i runs along the drawn path of road i, link 2i + 1 back. */
export const linksOf = roads => roads.flatMap(({ ends: [i, j], time, capacity }) => [
    { from: i, to: j, time, capacity }, { from: j, to: i, time, capacity }
]);

/** A standard normal number (Box-Muller). */
const gaussian = random => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(TAU * random());

/**
 * The morning commute in vehicles per hour. Suburbs send commuters downtown in proportion to their
 * size; `load` scales this to the capacity of the downtown avenues. A few people drive out of
 * downtown, and cross-town trips join suburbs on opposite sides of the city.
 */
export function makeTrips(random, { roads, zones }, load) {
    const sizes = zones.map(() => clamp(Math.exp(0.5 * gaussian(random)), 0.55, 1.8)), total = sum(sizes);
    const inbound = load * sum(roads.filter(road => road.kind === 'downtown').map(road => road.capacity)), trips = [];
    zones.forEach((zone, k) => {
        trips.push({ from: zone, to: 0, amount: inbound * sizes[k] / total });
        trips.push({ from: 0, to: zone, amount: 0.08 * inbound * sizes[k] / total });
    });
    const half = Math.floor(zones.length / 2), pairs = Array.from({ length: zones.length - half }, (_, k) => [k, k + half]);
    const scale = 0.3 * inbound / sum(pairs.map(([i, j]) => sizes[i] * sizes[j]));
    for (const [i, j] of pairs) {
        trips.push({ from: zones[i], to: zones[j], amount: scale * sizes[i] * sizes[j] / 2 });
        trips.push({ from: zones[j], to: zones[i], amount: scale * sizes[i] * sizes[j] / 2 });
    }
    return { trips, sizes };
}

/* ---------------------------------------- One round: a city whose commute is clearly faster with tolls */

/** The longest a gate reaches to each side of its road's middle: half the widest road, 3 units, and 4 for the largest toll. */
const GATE = (1.2 + 8) / 2 + 3 + 4;

/** The point halfway along a path, by length, and the direction across the path there. */
function middleOf(path) {
    const half = lengthOf(path) / 2;
    let s = half, i = 1;
    while (i < path.length - 1 && s > distance(path[i - 1], path[i])) s -= distance(path[i - 1], path[i++]);
    const [p, q] = [path[i - 1], path[i]], step = distance(p, q);
    return { middle: [p[0] + s / step * (q[0] - p[0]), p[1] + s / step * (q[1] - p[1])], across: [(q[1] - p[1]) / step, -(q[0] - p[0]) / step] };
}

/**
 * A city, its commute and its traffic: the first five Frank-Wolfe states, the equilibrium, the
 * optimum and its tolls, and the roads that get a gold gate. Null when the picture would not be
 * clear or the solver would take too long.
 */
export function poseTraffic(random) {
    const city = makeCity(random), load = 1 + 0.3 * random(), { trips, sizes } = makeTrips(random, city, load), { roads } = city;
    const links = linksOf(roads), network = { nodes: city.places.length, links, trips }, steps = [], gaps = [], shares = [];
    // The first five states of plain Frank-Wolfe are shown, and the four steps between them. The
    // bi-conjugate variant then finds the equilibrium, whose link flows are unique, in far fewer steps.
    assignTraffic(network, { tolerance: 0, most: 5, see: (k, flows, gap) => { steps.push(Float64Array.from(flows)); gaps.push(gap); }, moved: (k, share) => shares.push(share) });
    if (gaps[0] < 0.05) return null; // drivers must visibly crowd the routes that are fastest on empty roads
    // A step's caption says that some drivers switch to routes that are faster now. Each step moves
    // traffic toward the routes that are fastest at the current times, and it must go at least 1% of
    // the way there; a smaller step would hardly move anyone (1% of tries).
    if (shares.some(share => share < 0.01)) return null;
    // Caps on the iterations keep every try fast; the rare city that needs more is dropped. Dropping
    // about 1% of the cities whose optimum misses its cap slightly favors the easier cities.
    const ue = assignTraffic(network, { method: 'bfw', tolerance: 1e-4, most: 120 });
    if (!(ue.gap < 1e-4)) return null;
    const so = assignTraffic(network, { system: true, method: 'bfw', tolerance: 1e-4, most: 300 });
    if (!(so.gap < 1e-4)) return null;
    const before = totalTime(links, ue.flows) / 60, after = totalTime(links, so.flows) / 60; // vehicle-hours in the rush hour
    if (after > 0.95 * before) return null;
    // The change must show: several roads gain or lose a good part of the busiest road's traffic.
    const road = x => roads.map((_, i) => x[2 * i] + x[2 * i + 1]), [equilibrium, optimum] = [road(ue.flows), road(so.flows)];
    const busiest = Math.max(...equilibrium);
    if (optimum.filter((v, i) => Math.abs(v - equilibrium[i]) > 0.15 * busiest).length < 3) return null;
    // Congestion must show, but no road may carry more than 2.5 times its capacity.
    const ratios = roads.map(({ capacity }, i) => Math.max(ue.flows[2 * i], ue.flows[2 * i + 1]) / capacity);
    if (ratios.filter(v => v >= 1.2).length < 2 || Math.max(...ratios) > 2.5) return null;
    // Gold gates on the roads with the largest tolls, at least 36 units apart, five at most.
    const tolls = tollsFor(links, so.flows), roadToll = roads.map((_, i) => Math.max(tolls[2 * i], tolls[2 * i + 1])), largest = Math.max(...roadToll);
    const gates = [];
    for (const i of roads.map((_, i) => i).filter(i => roadToll[i] >= 0.15 * largest).sort((a, b) => roadToll[b] - roadToll[a])) {
        const { middle } = middleOf(roads[i].path);
        if (gates.length < 5 && gates.every(g => distance(middle, middleOf(roads[g].path).middle) > 36)) gates.push(i);
    }
    if (gates.length < 2) return null;
    // A gate, even at its longest (GATE units each side) and with its edge (3.5), keeps a unit clear of
    // every town (radius at most 5.5, edge 0.75) and of downtown (the square 8 units each side of the center).
    const square = [[-8, -8], [8, -8], [8, 8], [-8, 8], [-8, -8]].map(([x, y]) => [CENTER[0] + x, CENTER[1] + y]);
    const toSquare = p => Math.hypot(Math.max(Math.abs(p[0] - CENTER[0]) - 8, 0), Math.max(Math.abs(p[1] - CENTER[1]) - 8, 0));
    const clear = gates.every(i => {
        const { middle, across } = middleOf(roads[i].path), ends = [-1, 1].map(e => [middle[0] + e * GATE * across[0], middle[1] + e * GATE * across[1]]);
        // A segment and a square that do not meet are nearest at an end of the segment or a corner of the square.
        const downtown = crosses(ends, square) ? 0 : Math.min(...ends.map(toSquare), ...square.map(corner => away(corner, ends)));
        return downtown >= 4.6 && city.zones.every(z => away(city.places[z], ends) >= 11);
    });
    if (!clear) return null;
    return { city, sizes, links, trips, steps, shares, ue, so, before, after, roadToll, gates };
}

/* ---------------------------------------- The scene */

/** WHITE mixed with EMBER, channel by channel: 0 is white, 1 is ember. */
const ember = [1, 3, 5].map(i => parseInt(EMBER.slice(i, i + 2), 16));
const heatColor = s => '#' + ember.map(v => Math.round(255 + s * (v - 255)).toString(16).padStart(2, '0')).join('');

/** Traffic settles into equilibrium, then gold tolls spread it onto the outer ring and local streets. */
export function priceCongestion(random) {
    const problem = poseTraffic(random);
    if (!problem) return null;
    const { city: { places, roads, zones, river }, sizes, links, steps, ue, so, before, after, roadToll, gates } = problem;

    // Width is traffic in both directions, on one scale for the whole round; color is the congestion of the busier direction.
    const states = [...steps, ue.flows];
    const roadFlow = x => roads.map((_, i) => x[2 * i] + x[2 * i + 1]);
    const most = Math.max(...[...states, so.flows].flatMap(roadFlow));
    const widthOf = flow => 1.2 + 8 * flow / most;
    const heatOf = (x, i) => clamp((Math.max(x[2 * i], x[2 * i + 1]) / roads[i].capacity - 0.7) / 0.9);

    // Timeline in seconds. The first state grows in and holds; then one Frank-Wolfe step every `pace`
    // seconds up to the equilibrium; then the gates, and the flows move to the optimum.
    const appear = 0.3, grow = 0.8, first = 1.9, pace = 0.45, tolling = 5.6, toll = 0.7, spread = 6.4, moving = 2.2, seconds = 9.6;
    const stepAt = time => clamp(Math.floor((time - first) / pace) + 1, 0, states.length - 1); // index into states
    function flowsAt(time) {
        const x = new Float64Array(links.length);
        if (time >= tolling + toll) {
            const s = smooth(time, spread, moving);
            ue.flows.forEach((v, a) => { x[a] = v + s * (so.flows[a] - v); });
        } else if (time >= first) {
            const k = stepAt(time), from = states[k - 1], to = states[k], s = smooth(time, first + pace * (k - 1), 0.8 * pace);
            to.forEach((v, a) => { x[a] = from[a] + s * (v - from[a]); });
        } else if (time > appear) {
            const s = smooth(time, appear, grow);
            states[0].forEach((v, a) => { x[a] = s * v; });
        }
        return x;
    }

    // Cars: by Little's law a link holds its flow times its travel time in vehicles; one dot stands for
    // `per` of them, so the dots add up to total travel time, 100 at the equilibrium. Dots move at the
    // speed of their link, 4 model minutes a second.
    const per = before / 100, tick = 0.05, ticks = Math.ceil(seconds / tick) + 2;
    const progress = links.map(() => new Float32Array(ticks));
    for (let j = 1; j < ticks; j++) {
        const x = flowsAt((j - 1) * tick);
        links.forEach((link, a) => { progress[a][j] = (progress[a][j - 1] + tick * 4 / travelTime(link, x[a])) % 1; });
    }
    const geometry = roads.map(({ path }) => {
        const lengths = [0];
        path.slice(1).forEach((p, i) => lengths.push(lengths[i] + distance(path[i], p)));
        return { path, lengths, total: lengths.at(-1) };
    });
    /** The point at the share s of road i, `side` units to the right of its direction. */
    function pointOn(i, s, side) {
        const { path, lengths, total } = geometry[i], d = s * total;
        let k = 1;
        while (k < path.length - 1 && lengths[k] < d) k++;
        const [p, q] = [path[k - 1], path[k]], piece = lengths[k] - lengths[k - 1] || 1, f = clamp((d - lengths[k - 1]) / piece);
        return [p[0] + f * (q[0] - p[0]) - side * (q[1] - p[1]) / piece, p[1] + f * (q[1] - p[1]) + side * (q[0] - p[0]) / piece];
    }
    function drawCars(time, x, flow) {
        const j = Math.min(ticks - 2, Math.floor(time / tick)), f = time / tick - j, list = [];
        let held = 0, shown = 0;
        links.forEach((link, a) => {
            if (flow[a >> 1] <= 1) return; // no dots on the roads left in MIST
            // Rounding the running total keeps the sum of all dots exact.
            held += x[a] * travelTime(link, x[a]) / 60 / per;
            const count = Math.round(held) - shown, u0 = progress[a][j], u = u0 + f * ((progress[a][j + 1] - u0 + 1) % 1);
            shown += count;
            for (let c = 0; c < count; c++) {
                const s = (c * 0.6180339887 + u) % 1; // golden-ratio spacing stays even as dots come and go
                list.push(pointOn(a >> 1, a % 2 ? 1 - s : s, a % 2 ? -1.8 : 1.8)); // right-hand traffic
            }
        });
        return list.length ? stroke(list.map(([px, py]) => `M${short(px)} ${short(py)}h0`).join(''), BLUE, 2) : '';
    }

    // Gold gates across the roads with the largest tolls, longer for larger tolls, always wider than the road.
    const largest = roadToll[gates[0]], marks = gates.map(i => ({ i, ...middleOf(roads[i].path), size: roadToll[i] / largest }));
    function drawGates(time, flow) {
        const s = eased(time, tolling, toll);
        if (!s) return '';
        return marks.map(({ i, middle: [mx, my], across: [nx, ny], size }) => {
            const half = s * (widthOf(flow[i]) / 2 + 3 + 4 * size), d = through([[mx - half * nx, my - half * ny], [mx + half * nx, my + half * ny]]);
            return stroke(d, BLUE, 7, { 'stroke-linecap': 'butt' }) + stroke(d, GOLD, 3.6, { 'stroke-linecap': 'butt' });
        }).join('');
    }

    const biggest = Math.max(...sizes);
    const towns = zones.map((z, k) => dot(places[z], 3 + 2.5 * Math.sqrt(sizes[k] / biggest), WHITE, { stroke: BLUE, 'stroke-width': 1.5 })).join('')
        + square(places[0], 7);
    // Totals are good to about 0.1% at a relative gap of 1e-4, so they are rounded to tens of hours,
    // and the saving comes from the rounded totals so that the caption adds up.
    const tens = v => 10 * Math.round(v / 10), number = v => tens(v).toLocaleString('en-US');
    const saving = `by ${Math.round(100 * (1 - tens(after) / tens(before)))}%, from ${number(before)} to ${number(after)} hours`;

    return {
        seconds,
        alt: `A simulated city of ring roads, avenues and local streets, in a static model of one morning rush hour. Line width shows traffic, orange shows congestion, and dots are cars. Frank–Wolfe steps first move traffic to faster routes; a bi-conjugate Frank–Wolfe solver then finds the state where no driver can save time by switching. Congestion tolls then charge each driver, road by road, for the delay they cause others; gold bars mark the largest. Total travel time falls ${saving}.`,
        backdrop: (river ? stroke(through(river), RIVER, 7) : '') + stroke(roads.map(({ path }) => through(path)).join(''), MIST, 1, { opacity: 0.45 }),
        draw(time) {
            const x = flowsAt(time), flow = roadFlow(x);
            const lines = roads.map((_, i) => i).filter(i => flow[i] > 1).sort((a, b) => flow[a] - flow[b])
                .map(i => stroke(through(roads[i].path), heatColor(heatOf(x, i)), widthOf(flow[i]))).join('');
            return lines + drawCars(Math.min(time, seconds), x, flow) + drawGates(time, flow) + towns;
        },
        caption(time) {
            if (time < first) return 'Frank–Wolfe first routes every driver as if the roads were empty.';
            const k = stepAt(time);
            if (k < states.length - 1) return `Frank–Wolfe step ${k + 1}: some drivers switch to routes that are faster now.`;
            if (time < tolling) return 'At equilibrium, no driver can save time by switching routes.';
            if (time < spread + moving) return 'Gold tolls charge each driver for the delay they cause others.';
            return `Tolls cut total travel time ${saving}.`;
        }
    };
}

/** The scene of the card, and the seed of the problem in its still version. */
export const figure = { scenes: [priceCongestion], seed: 17 };
