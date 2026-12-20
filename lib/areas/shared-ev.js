// Shared and Electric Mobility: charging stations for electric cars on the 2011 Korean expressways.
//
// Follows Chung and Kwon (2015), "Multi-period planning for electric-car charging station locations:
// a case of Korean expressways" (European Journal of Operational Research 242(2), 677-687), on the
// lab's data of that paper: each year keeps the stations already open and adds those that complete
// the most trips (the paper's forward myopic method), and each year is solved exactly, for one or
// two new stations. Simplified: a trip is one way, and the car leaves full and charges to full at
// stations on its path, where the paper's flow-refueling model counts round trips; and the demand is
// 2,000 trips drawn in proportion to the 2011 traffic between the busiest pairs of interchanges.
//
// The scene follows the contract in lib/sector-drawings.js. The map is lib/areas/shared-ev-map.js,
// written by _tools/build-korea-map.py; distances along paths are integer tenths of a km, so that
// every comparison with the range is exact.

import {
    BLUE, GOLD, MIST, WHITE, between, clamp, dot, eased, element, integer, label, ringAt, short, smooth, steady, stroke, sum, through
} from '../sector-drawings.js';
import { expressways } from './shared-ev-map.js';

const EPS = 1e-9;

/* ---------------------------------------- Charging stations on expressways */

/** Unpacks the expressway data: places in drawing units, links with their length in tenths of a km. */
export function expresswayNetwork({ nodes, links: flat }) {
    const places = Array.from({ length: nodes.length / 2 }, (_, i) => [nodes[2 * i] / 10, nodes[2 * i + 1] / 10]);
    const links = places.map(() => []), ends = [], tenths = [], ids = new Map();
    for (let k = 0; k < flat.length; k += 3) {
        const [a, b, length] = [flat[k], flat[k + 1], flat[k + 2]];
        ids.set(a * places.length + b, ends.length).set(b * places.length + a, ends.length);
        ends.push([a, b]);
        tenths.push(length);
        links[a].push({ to: b, length });
        links[b].push({ to: a, length });
    }
    return { places, links, ends, tenths, linkOf: (a, b) => ids.get(a * places.length + b) };
}

/**
 * The tree of shortest paths from `from`: the node before each node, or -1. It is the tree of
 * shortestPaths in lib/sector-solvers.js, which settles the nearest node first and, among equals,
 * the one queued first. A heap does the same faster, which matters because the first round, played
 * when the page loads, builds 85 trees.
 */
export function pathTree(links, from) {
    const length = links.map(() => Infinity), before = new Int32Array(links.length).fill(-1), heap = [];
    let queued = 0;
    const first = (i, j) => heap[i][0] < heap[j][0] || (heap[i][0] === heap[j][0] && heap[i][1] < heap[j][1]);
    const swap = (i, j) => { [heap[i], heap[j]] = [heap[j], heap[i]]; };
    const push = (distance, v) => {
        heap.push([distance, queued++, v]);
        for (let i = heap.length - 1; i && first(i, (i - 1) >> 1); i = (i - 1) >> 1) swap(i, (i - 1) >> 1);
    };
    const pop = () => {
        const top = heap[0], last = heap.pop();
        if (!heap.length) return top;
        heap[0] = last;
        for (let i = 0, k = 0; ; i = k) {
            if (2 * i + 1 < heap.length && first(2 * i + 1, k)) k = 2 * i + 1;
            if (2 * i + 2 < heap.length && first(2 * i + 2, k)) k = 2 * i + 2;
            if (k === i) return top;
            swap(i, k);
        }
    };
    length[from] = 0;
    push(0, from);
    while (heap.length) {
        const [distance, , v] = pop();
        if (distance > length[v]) continue; // queued again since, nearer
        for (const link of links[v]) {
            if (distance + link.length >= length[link.to]) continue;
            length[link.to] = distance + link.length;
            before[link.to] = v;
            push(length[link.to], link.to);
        }
    }
    return before;
}

/**
 * The shortest path of every trip [from, to, volume in hundreds]: its nodes, their distance from
 * `from` in tenths of a km, its links, its length in km and its volume. One tree of shortest paths
 * serves all trips from the same node, so the data lists trips from few nodes.
 */
export function tripPaths(network, trips) {
    const { links, tenths, linkOf } = network, trees = new Map(), paths = [];
    for (let k = 0; k < trips.length; k += 3) {
        const [from, to, hundreds] = [trips[k], trips[k + 1], trips[k + 2]];
        if (!trees.has(from)) trees.set(from, pathTree(links, from));
        const before = trees.get(from), nodes = [to], at = [0], ids = [];
        while (nodes.at(-1) !== from) nodes.push(before[nodes.at(-1)]);
        nodes.reverse();
        for (let s = 1; s < nodes.length; s++) {
            const id = linkOf(nodes[s - 1], nodes[s]);
            ids.push(id);
            at.push(at[s - 1] + tenths[id]);
        }
        paths.push({ nodes, at, links: ids, length: at.at(-1) / 10, volume: 100 * hundreds });
    }
    return paths;
}

/** How often each item is drawn in `count` draws, in proportion to its volume (binary search on the running totals). */
export function drawTrips(volumes, count, random) {
    const upTo = [], drawn = volumes.map(() => 0);
    volumes.forEach((v, i) => upTo.push((i ? upTo[i - 1] : 0) + v));
    for (let k = 0; k < count; k++) {
        const value = random() * upTo.at(-1);
        let [low, high] = [0, volumes.length - 1];
        while (low < high) {
            const middle = (low + high) >> 1;
            if (upTo[middle] > value) high = middle;
            else low = middle + 1;
        }
        drawn[low]++;
    }
    return drawn;
}

/**
 * The one-way rule: the car leaves the start full, charges to full at every station on its path,
 * and never drives more than `range` km between charges. `stations` is a Uint8Array over nodes.
 */
export function completes({ nodes, at }, stations, range) {
    const reach = 10 * range;
    let last = 0;
    for (let s = 1; s < nodes.length - 1; s++) {
        if (!stations[nodes[s]]) continue;
        if (at[s] - last > reach) return false;
        last = at[s];
    }
    return at.at(-1) - last <= reach;
}

/** The stretches between charges that are longer than the range, as [from, to] indices into the path; both ends of the trip count as charges. */
export function longStretches({ nodes, at }, stations, range) {
    const list = [];
    let last = 0;
    for (let s = 1; s < nodes.length; s++) {
        if (s < nodes.length - 1 && !stations[nodes[s]]) continue;
        if (at[s] - at[last] > 10 * range) list.push([last, s]);
        last = s;
    }
    return list;
}

/**
 * One year of the forward myopic method, solved exactly for `count` = 1 or 2 new stations: the set
 * that completes the most weight of trips, given the stations open. Returns { nodes, value }, where
 * value is the weight that the new stations complete. Ties go to the first set in node order.
 *
 * Every stretch longer than the range needs a new station inside it. One station completes a trip
 * with one long stretch [a, b] from any node in its window (within range of both a and b). Two
 * stations complete a trip with one long stretch if either is in the window, or if together they cut
 * it into three short pieces; and a trip with two long stretches if each is in one window.
 * `scratch`, a Float64Array of size * size, saves allocating the table of pairs every year.
 */
export function bestStations(paths, weights, stations, range, size, count, scratch = null) {
    const reach = 10 * range, single = new Float64Array(size);
    const extra = count === 2 ? (scratch ? scratch.fill(0) : new Float64Array(size * size)) : null;
    const add = (u, v, w) => { extra[u < v ? u * size + v : v * size + u] += w; };
    for (let q = 0; q < paths.length; q++) {
        const w = weights[q];
        if (!w) continue;
        const { nodes, at } = paths[q], stretches = longStretches(paths[q], stations, range);
        if (!stretches.length || stretches.length > count) continue;
        // Positions only grow along a path, so a window is a run [first, last] of it; empty when first > last.
        const windows = stretches.map(([a, b]) => {
            let [first, last] = [a + 1, b - 1];
            while (first < b && at[b] - at[first] > reach) first++;
            while (last > a && at[last] - at[a] > reach) last--;
            return [first, last];
        });
        if (stretches.length === 2) {
            const [[s0, s1], [t0, t1]] = windows;
            for (let s = s0; s <= s1; s++) for (let t = t0; t <= t1; t++) add(nodes[s], nodes[t], w);
            continue;
        }
        const [[a, b]] = stretches, [[first, last]] = windows;
        for (let s = first; s <= last; s++) single[nodes[s]] += w;
        if (count === 1) continue;
        for (let s = first; s <= last; s++) for (let t = s + 1; t <= last; t++) add(nodes[s], nodes[t], -w); // counted twice above
        // Two stations that cut the stretch into three short pieces: one within range of a but not of b,
        // and one within range of b but not of a, within range of each other.
        for (let s = a + 1; s <= last && s < first; s++) {
            for (let t = Math.max(first, last + 1); t < b && at[t] - at[s] <= reach; t++) add(nodes[s], nodes[t], w);
        }
    }
    let best = { nodes: [], value: -1 };
    for (let u = 0; u < size; u++) {
        if (stations[u]) continue;
        if (count === 1) {
            if (single[u] > best.value + EPS) best = { nodes: [u], value: single[u] };
            continue;
        }
        for (let v = u + 1; v < size; v++) {
            if (stations[v]) continue;
            const value = single[u] + single[v] + extra[u * size + v];
            if (value > best.value + EPS) best = { nodes: [u, v], value };
        }
    }
    return best;
}

/** The forward myopic plan (Chung and Kwon 2015, Section 3.2): every year keeps the stations open and adds the best `perYear`, 1 or 2. */
export function forwardMyopic(paths, weights, range, perYear, years, size) {
    const stations = new Uint8Array(size), plan = [], scratch = perYear === 2 ? new Float64Array(size * size) : null;
    for (let year = 0; year < years; year++) {
        const { nodes, value } = bestStations(paths, weights, stations, range, size, perYear, scratch);
        for (const v of nodes) stations[v] = 1;
        plan.push({ added: nodes, value, done: paths.map(path => completes(path, stations, range)) });
    }
    return plan;
}

/**
 * Where a car stops to charge on its path with stations `open`, charging only when the next charge
 * point would be out of reach: the fewest stops, by the classic argument for this greedy rule.
 * Returns indices into the path, or null when the trip is impossible.
 */
export function fewestStops({ nodes, at }, open, range) {
    const reach = 10 * range, stops = [];
    let last = 0;
    for (let s = 1; s < nodes.length; s++) {
        if (at[s] - at[last] > reach) return null;
        if (s === nodes.length - 1 || !open[nodes[s]]) continue;
        let next = s + 1; // the next charge point
        while (next < nodes.length - 1 && !open[nodes[next]]) next++;
        if (at[next] - at[last] > reach) { stops.push(s); last = s; }
    }
    return stops;
}

/* ---------------------------------------- The scene */

const korea = expresswayNetwork(expressways), size = korea.places.length;
let koreaTrips = null; // traced in the first round rather than when the page loads
const pairsOf = list => Array.from({ length: list.length / 2 }, (_, i) => [list[2 * i] / 10, list[2 * i + 1] / 10]);
const land = expressways.outline.map(ring => through(pairsOf(ring)) + 'Z').join('');
const koreaMap = element('path', { d: land, fill: WHITE, 'fill-opacity': 0.07, stroke: MIST, 'stroke-width': 0.8, 'stroke-opacity': 0.55, 'stroke-linejoin': 'round' })
    + stroke(korea.ends.map(([a, b]) => through([korea.places[a], korea.places[b]])).join(''), MIST, 0.9, { opacity: 0.5 });
const bars = { left: 226, right: 464, top: 52, bottom: 190 };
// The range bar ends at the east edge of the map, near Dokdo. Its label stands on its left, on its own
// line: above the bar, the label would read on with the years of the chart.
const BATTERY = { right: 200, y: 229 };

/** Links grouped by the width that their flow gives them, one path per width. */
function flowLines(flow, most, color, more) {
    const groups = new Map();
    flow.forEach((f, e) => {
        if (f <= 0) return;
        const width = Math.round(2 * (0.8 + 3.4 * Math.sqrt(f / most))) / 2, [a, b] = korea.ends[e];
        groups.set(width, (groups.get(width) ?? '') + through([korea.places[a], korea.places[b]]));
    });
    return [...groups].sort((a, b) => b[0] - a[0]).map(([width, d]) => stroke(d, color, width, more)).join('');
}

/** A car seen from above, like the truck of the mobility figures but smaller. */
const carIcon = ([x, y], turn) => element('g', { transform: `translate(${short(x)} ${short(y)}) rotate(${short(turn)})` },
    element('rect', { x: -8, y: -5, width: 16, height: 10, rx: 3, fill: BLUE })
    + element('rect', { x: -6.5, y: -3.5, width: 13, height: 7, rx: 2, fill: WHITE })
    + element('rect', { x: 1.5, y: -2.6, width: 2.6, height: 5.2, rx: 0.8, fill: BLUE }));

/** Where a car is after driving `km` along a path, the direction it faces, and the index of the link it is on. */
function onPath({ nodes, at }, km) {
    let s = 1;
    while (s < at.length - 1 && at[s] < 10 * km) s++;
    const [p, q] = [korea.places[nodes[s - 1]], korea.places[nodes[s]]], part = clamp((10 * km - at[s - 1]) / (at[s] - at[s - 1]));
    return { point: between(p, q, part), turn: Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI, step: s };
}

const reversed = ({ nodes, at, length }) => ({ nodes: [...nodes].reverse(), at: at.map(x => at.at(-1) - x).reverse(), length });
const percent = share => `${Math.round(100 * share)}%`;
const stopsIn = (count, word = 'charging stop') => (count === 1 ? `one ${word}` : `${count} ${word}s`);

/**
 * An electric car runs out of charge on a long trip. Stations open year by year where they let the
 * most simulated trips through, the share of trips an electric car can make grows, and the car makes
 * the trip, charging on the way.
 */
export function chargeExpressways(random) {
    const range = 10 * integer(random, 10, 20), perYear = integer(random, 1, 2), years = integer(random, 4, 6), count = 2000;
    const paths = (koreaTrips ??= tripPaths(korea, expressways.trips));
    // Simulated trips of electric cars, in proportion to the 2011 traffic among the trips longer than the range.
    const long = paths.flatMap(({ at }, q) => (at.at(-1) > 10 * range ? [q] : [])), weights = paths.map(() => 0);
    drawTrips(long.map(q => paths[q].volume), count, random).forEach((w, i) => { weights[long[i]] = w; });
    const plan = forwardMyopic(paths, weights, range, perYear, years, size);
    const shares = plan.map(({ done }) => sum(weights.map((w, q) => (done[q] ? w : 0))) / count);
    // Growth must be visible: a first bar, room above it, and every year adding to it.
    if (shares[0] < 0.08 || shares[0] > 0.5 || shares.at(-1) > 0.97 || shares.at(-1) - shares[0] < 0.25) return null;
    if (shares.some((s, t) => t && s - shares[t - 1] < 0.04)) return null;

    const open = new Uint8Array(size);
    plan.forEach(({ added }) => added.forEach(node => { open[node] = 1; }));
    // The trip that the car drives: one of the simulated trips that became possible, drawn by weight among
    // those that need the most stops, two at most, which shows charging on the way. The fewest stops are
    // the same both ways, so the direction is drawn after; where the car stops depends on it.
    const possible = long.filter(q => weights[q] && plan.at(-1).done[q]).map(q => ({ q, stops: Math.min(2, fewestStops(paths[q], open, range).length) }));
    const needed = Math.max(0, ...possible.map(({ stops }) => stops)), pool = possible.filter(({ stops }) => stops === needed && stops > 0);
    if (!pool.length) return null;
    let left = random() * sum(pool.map(({ q }) => weights[q])), pick = 0;
    while (pick < pool.length - 1 && (left -= weights[pool[pick].q]) >= 0) pick++;
    const trip = random() < 0.5 ? paths[pool[pick].q] : reversed(paths[pool[pick].q]);
    const charges = fewestStops(trip, open, range).map(s => trip.at[s] / 10), km = Math.round(trip.length);

    const flowOf = done => {
        const flow = new Float64Array(korea.ends.length);
        paths.forEach(({ links }, q) => { if (weights[q] && (!done || done[q])) for (const e of links) flow[e] += weights[q]; });
        return flow;
    };
    const demand = flowOf(null), most = Math.max(...demand), covered = plan.map(({ done }) => flowOf(done));
    const lines = covered.map(flow => flowLines(flow, most, GOLD));
    // What changes in a year, drawn over the year before.
    const changes = covered.map((flow, t) => flowLines(flow.map((f, e) => (!t || f > covered[t - 1][e] ? f : 0)), most, GOLD));
    const opened = plan.map(({ added }) => added.map(node => korea.places[node]));

    const intro = 2.6, pace = 5.2 / years, finale = intro + pace * years + 0.2, pause = 0.22, driving = 1.7;
    const arrive = finale + driving + pause * charges.length, seconds = arrive + 0.5;
    const yearAt = time => clamp(Math.floor((time - intro) / pace), -1, years - 1);
    const slot = (bars.right - bars.left) / years, barWidth = Math.min(34, 0.62 * slot), height = bars.bottom - bars.top;
    const center = t => bars.left + slot * (t + 0.5);
    const scale = range * expressways.km, battery = { x: BATTERY.right - scale, y: BATTERY.y };
    const route = trip.nodes.map(v => korea.places[v]), origin = route[0], destination = route.at(-1);

    /** The car in the last act: km driven and charge left, with a pause at every charging stop. */
    function drive(time) {
        let clock = time - finale, done = 0;
        const speed = trip.length / driving;
        for (const stop of [...charges, trip.length]) {
            const leg = (stop - done) / speed, last = done;
            if (clock < leg) return { km: done + speed * Math.max(0, clock), left: range - speed * Math.max(0, clock), charging: null };
            clock -= leg;
            done = stop;
            if (stop === trip.length) return { km: done, left: range - (stop - last), arrived: true, charging: null };
            if (clock < pause) return { km: done, left: range - (stop - last) * (1 - smooth(clock, 0, pause)), charging: clock / pause, at: stop };
            clock -= pause;
        }
        return { km: done, left: range, arrived: true, charging: null };
    }

    return {
        alt: `A map of South Korea and its expressway network in 2011. White lines show ${count.toLocaleString('en-US')} simulated trips longer than ${range} km, `
            + `drawn in proportion to 2011 traffic between the busiest pairs of interchanges. An electric car with a ${range} km range cannot make them without charging. `
            + 'In this model each trip is one way, and the car leaves full and charges to full at stations on its path. '
            + `Each year for ${years} years, ${perYear === 1 ? 'one charging station opens at the interchange that completes' : 'two charging stations open at the interchanges that complete'} the most trips, keeping the stations already open. `
            + `Gold lines show the trips that the car can make, and bars show their share rise from ${percent(shares[0])} to ${percent(shares.at(-1))}. `
            + `Then the car drives a ${km} km trip with ${stopsIn(charges.length)}.`,
        seconds,
        backdrop: koreaMap + flowLines(demand, most, WHITE, { opacity: 0.4 })
            + Array.from({ length: years }, (_, t) => element('rect', { x: center(t) - barWidth / 2, y: bars.top, width: barWidth, height, rx: 2, fill: WHITE, opacity: 0.12 })).join('')
            + label([center(0), bars.bottom + 22], 'year 1', { fill: MIST }) + label([center(years - 1), bars.bottom + 22], `year ${years}`, { fill: MIST })
            + label([(bars.left + bars.right) / 2, 20], 'long trips possible by EV')
            + element('rect', { x: battery.x, y: battery.y - 3, width: scale, height: 6, rx: 1.5, fill: 'none', stroke: MIST, 'stroke-width': 1 })
            + label([battery.x - 5, battery.y + 6], `${range} km`, { fill: MIST, 'text-anchor': 'end' }),
        draw(time) {
            const year = yearAt(time), into = time - intro - pace * year, out = [];
            // While the car drives, the other trips step back. They return in the finished picture.
            const spot = Math.min(steady(time, finale - 0.2, 0.3), 1 - steady(time, arrive + 0.1, 0.35)), back = 1 - 0.55 * spot;
            const flows = [], settled = year === years - 1 && into > 0.9;
            if (year >= 1) flows.push(settled ? lines[year] : lines[year - 1]);
            if (year >= 0 && !(settled && year >= 1)) flows.push(element('g', { opacity: steady(into, 0.25, 0.5) }, year ? changes[year] : lines[0]));
            out.push(back < 1 ? element('g', { opacity: back }, flows.join('')) : flows.join(''));
            opened.forEach((places, t) => {
                if (t > year) return;
                const pop = t < year ? 1 : eased(into, 0, 0.35);
                for (const p of places) {
                    if (t === year && into < 0.9) out.push(ringAt(p, 4 + 9 * steady(into, 0, 0.9), GOLD, 1.4, { fill: 'none', opacity: 1 - steady(into, 0, 0.9) }));
                    out.push(dot(p, 3.6 * pop, GOLD, { stroke: BLUE, 'stroke-width': 1.2 }));
                }
            });
            shares.forEach((s, t) => {
                if (t > year) return;
                const grow = t < year ? 1 : eased(into, 0.25, 0.6), top = bars.bottom - height * s * grow;
                out.push(element('rect', { x: center(t) - barWidth / 2, y: top, width: barWidth, height: bars.bottom - top, rx: 2, fill: GOLD }));
                if (grow === 1) out.push(label([center(t), top - 6], percent(s), { class: 'sector-gate' }));
            });
            // The car: out of charge at first, and through the whole trip in the end.
            let car = null, left = 0, color = WHITE;
            if (time < intro) {
                const driven = range * smooth(time, 0.3, 1.3), seen = 1 - steady(time, intro - 0.3, 0.3);
                left = range - driven;
                out.push(element('g', { opacity: seen }, stroke(through(route), BLUE, 5) + stroke(through(route), WHITE, 2, { 'stroke-dasharray': '2 3' })
                    + ringAt(destination, 4, WHITE, 1.8) + dot(origin, 3, WHITE, { stroke: BLUE, 'stroke-width': 1.2 })));
                car = { ...onPath(trip, driven), opacity: seen };
            } else if (time >= finale && time < seconds) {
                const now = drive(time), { point, turn, step } = onPath(trip, now.km), driven = now.arrived ? route : [...route.slice(0, step), point];
                left = now.left;
                if (now.charging !== null) color = GOLD;
                out.push(element('g', { opacity: spot }, stroke(through(route), WHITE, 1.6, { 'stroke-dasharray': '2 3' }) + stroke(through(driven), BLUE, 5.5) + stroke(through(driven), GOLD, 2.8)
                    + (now.arrived ? dot(destination, 4.4, GOLD, { stroke: BLUE, 'stroke-width': 1.4 }) : ringAt(destination, 4, WHITE, 1.8))
                    + dot(origin, 3, WHITE, { stroke: BLUE, 'stroke-width': 1.2 })));
                if (now.charging !== null) out.push(ringAt(onPath(trip, now.at).point, 4.5 + 7 * now.charging, GOLD, 1.4, { fill: 'none', opacity: 1 - now.charging }));
                if (!now.arrived) car = { point, turn, opacity: 1 };
            } else if (time >= seconds) left = range;
            if (left > 0.5) out.push(element('rect', { x: battery.x + 1, y: battery.y - 2, width: Math.max(0.1, (scale - 2) * left / range), height: 4, rx: 1, fill: color }));
            if (car) out.push(element('g', { opacity: car.opacity }, carIcon(car.point, car.turn)));
            return out.join('');
        },
        caption(time) {
            if (time < intro) return `An EV with a ${range} km range runs out of charge on this trip.`;
            if (time < intro + 2.6) return perYear === 1 ? 'Each year, one station opens where it enables the most long trips.' : 'Each year, two stations open where they enable the most long trips.';
            if (time < finale) return `Gold: trips over ${range} km that an EV can now make. White: not yet.`;
            if (time < seconds) return `With ${stopsIn(charges.length)}, the EV now makes this ${km} km trip.`;
            return `After ${years} years, ${perYear * years} stations let EVs make ${percent(shares.at(-1))} of the long trips shown.`;
        }
    };
}

export const figure = { scenes: [chargeExpressways], seed: 18 };
