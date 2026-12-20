// Hazardous Materials Transportation and Risk: a hazmat truck route that weighs rare accidents.
//
// The network is the lab's own Albany, New York network (hazmat-map.js) of Toumazis, Kwon and Batta
// (2013), "Value-at-Risk and Conditional Value-at-Risk Minimization for Hazardous Materials Routing",
// and of Kang, Batta and Kwon (2014), "Value-at-Risk Model for Hazardous Material Transportation":
// 90 junctions and 149 roads, each with its miles and the people who live within a mile of it.
// Each round picks two junctions. A dial of caution then steps from the average trip to the worst
// 1 in 10^5, 10^6 and 10^7 trips, and at each step the figure finds the route with the least
// conditional value-at-risk (CVaR) of the people exposed, as in Toumazis, Kwon and Batta (2013).
//
// Simplified: a trip has at most one accident (the papers' standard approximation; the exact CVaR is
// lower by a fraction no larger than the trip's accident chance), every mile has the same accident
// chance (as in the data), and caution takes four levels instead of any level. More caution does not
// make routes steadily longer, so the captions report the people near each route's worst stretch, and
// the null rules of routeHazmat keep that number from rising along the dial.

import { albany } from './hazmat-map.js';
import {
    along, BLUE, clamp, dot, eased, element, EMBER, GOLD, heading, HEIGHT, integer, label, lengthOf, MIST, ringAt, short,
    smooth, square, steady, stroke, sum, through, truckIcon, WHITE, WIDTH
} from '../sector-drawings.js';
import { distance, roadNetwork } from '../sector-solvers.js';

/* ---------------------------------------- Routes that weigh rare accidents */

/** The Albany network of hazmat-map.js: places and stretches as in roadNetwork, links by road number. */
export function hazmatNetwork({ junctions, roads, miles, people }) {
    const { places, stretches } = roadNetwork({ junctions, roads }), links = places.map(() => []);
    roads.forEach(([a, b], road) => { links[a].push({ to: b, road }); links[b].push({ to: a, road }); });
    return { places, links, stretches, miles, people };
}

/** Dijkstra's algorithm for the cost `weight(road)`. Among equally cheap routes, the one with the fewest miles. */
export function cheapestRoute({ places, links, miles }, from, to, weight) {
    const n = places.length, cost = Array(n).fill(Infinity), far = Array(n).fill(Infinity), via = Array(n).fill(-1), done = Array(n).fill(false);
    cost[from] = far[from] = 0;
    for (;;) {
        let v = -1;
        for (let i = 0; i < n; i++) if (!done[i] && cost[i] < Infinity && (v < 0 || cost[i] < cost[v] || (cost[i] === cost[v] && far[i] < far[v]))) v = i;
        if (v < 0 || v === to) break;
        done[v] = true;
        for (const { to: u, road } of links[v]) {
            const c = cost[v] + weight(road), m = far[v] + miles[road];
            if (!done[u] && (c < cost[u] || (c === cost[u] && m < far[u]))) [cost[u], far[u], via[u]] = [c, m, road];
        }
    }
    const roads = [], nodes = [to];
    for (let v = to; v !== from;) {
        const road = via[v], { to: u } = links[v].find(link => link.road === road);
        roads.unshift(road);
        nodes.unshift(v = u);
    }
    return { cost: cost[to], miles: far[to], roads, nodes };
}

/**
 * Routes with the least conditional value-at-risk (CVaR) of the people exposed to an accident
 * (Toumazis, Kwon and Batta 2013). With at most one accident per trip, a route exposes people[r]
 * with chance rate * miles[r] for each of its roads r, and nobody otherwise. For alpha < 1,
 *     CVaR = min over eta >= 0 of eta + 1 / (1 - alpha) * sum over the route of chance * (people - eta)+.
 * The best eta is 0 or the people of some road, so one shortest path for every candidate eta finds the
 * best route at every level. `trips` lists 1 / (1 - alpha) for each level; 1 means the expected value.
 */
export function leastCvarRoutes(network, from, to, trips, rate = 5e-7) {
    const { miles, people } = network, lines = [];
    for (const eta of [0, ...new Set(people)].sort((a, b) => a - b)) {
        const route = cheapestRoute(network, from, to, r => rate * miles[r] * Math.max(0, people[r] - eta));
        lines.push({ eta, ...route });
        if (route.cost === 0) break; // a larger eta only adds to eta + 0
    }
    return trips.map(n => {
        let best = null;
        for (const line of lines) {
            const cvar = line.eta + n * line.cost;
            // Two eta lines rarely reach the same least CVaR (to 1e-12); then fewer miles win, as in cheapestRoute, whatever the order of the etas.
            if (!best || cvar < best.cvar * (1 - 1e-12) || (cvar <= best.cvar * (1 + 1e-12) && line.miles < best.miles)) best = { cvar, ...line };
        }
        return best;
    });
}

/* ---------------------------------------- The scene: a truck route near Albany */

const pairsOf = list => Array.from({ length: list.length / 2 }, (_, i) => [list[2 * i] / 10, list[2 * i + 1] / 10]);

const albanyRoads = hazmatNetwork(albany);
// Census tracts with more than 100, 1,000 and 10,000 residents per square mile, brighter and brighter, under the roads.
const albanyMap = albany.population.map((rings, k) => element('path', {
    d: rings.map(ring => through(pairsOf(ring)) + 'Z').join(''), fill: WHITE, 'fill-rule': 'evenodd', opacity: [0.08, 0.14, 0.24][k]
})).join('') + stroke(albanyRoads.stretches.map(through).join(''), MIST, 1, { opacity: 0.5 });

/**
 * truckIcon at 80 percent with a hazmat placard, a diamond, on its cargo box. Four junctions lie within
 * 10 units of the frame's edge, so the truck moves in just enough to keep its body, 24 by 14.4 units, inside.
 */
function hazmatTruck([x, y], turn) {
    const cos = Math.abs(Math.cos(turn * Math.PI / 180)), sin = Math.abs(Math.sin(turn * Math.PI / 180));
    const half = [12 * cos + 7.2 * sin, 12 * sin + 7.2 * cos];
    const at = [clamp(x, half[0], WIDTH - half[0]), clamp(y, half[1], HEIGHT - half[1])];
    return element('g', { transform: `translate(${short(at[0])} ${short(at[1])}) rotate(${short(turn)}) scale(0.8)` },
        truckIcon([0, 0], 0) + element('path', { d: 'M-4.5 -5.2L0.7 0L-4.5 5.2L-9.7 0Z', fill: EMBER, stroke: BLUE, 'stroke-width': 0.9 }));
}

/** The largest distance from a point of one route to the other, both ways (Hausdorff), in drawing units. Stops early at 6, a visible difference. */
function apart(a, b) {
    const toLine = (p, line) => Math.min(...line.slice(1).map((q, i) => {
        const o = line[i], dx = q[0] - o[0], dy = q[1] - o[1], s = clamp(((p[0] - o[0]) * dx + (p[1] - o[1]) * dy) / (dx * dx + dy * dy || 1));
        return Math.hypot(p[0] - o[0] - s * dx, p[1] - o[1] - s * dy);
    }));
    const points = line => line.slice(1).flatMap((q, i) => {
        const steps = Math.ceil(distance(line[i], q) / 2);
        return Array.from({ length: steps }, (_, k) => line[i].map((v, c) => v + (q[c] - v) * (k + 1) / steps));
    });
    let far = 0;
    for (const [one, other] of [[a, b], [b, a]]) for (const p of points(one)) { far = Math.max(far, toLine(p, other)); if (far >= 6) return far; }
    return far;
}

/**
 * The routes as the viewer sees them. `paths` holds the shortest route, then the route of each stop of the dial.
 * The result lists the stops (1 to 4) whose route looks new, at least 6 units by `apart` from the last one shown,
 * and is what the alt text counts. Null when a shown route comes back within 6 units of one shown two or more stops before.
 */
export function shownRoutes(paths) {
    const shown = [1];
    for (let k = 2; k < paths.length; k++) if (apart(paths[shown.at(-1)], paths[k]) >= 6) shown.push(k);
    return shown.some((k, i) => shown.slice(0, Math.max(0, i - 1)).some(j => apart(paths[j], paths[k]) < 6)) ? null : shown;
}

// The dial of caution: least risk on the average trip, then in the worst 1 in 10^5, 10^6 and 10^7 trips.
const cautionLevels = [1, 1e5, 1e6, 1e7].map((trips, k) => ({
    trips, name: k ? `worst 1 in 10<tspan dy="-6" font-size="70%">${k + 4}</tspan>` : 'average trip'
}));
const caution = { x: 282, top: 60, gap: 40 }, stopAt = k => [caution.x, caution.top + caution.gap * k];
const peopleText = value => (Math.round(value / 100) * 100).toLocaleString('en-US');
const milesText = value => value.toFixed(1);

/**
 * The shortest route between two random junctions, then the least-CVaR route at each stop of the dial,
 * then a hazmat truck on the most cautious one. Only pairs that make a clear story are posed: junctions
 * at least 50 units (about 8 miles) apart, at least two visible changes of route, no route that comes
 * back, a worst stretch that never gets worse along the dial, and a last route that clearly avoids the
 * shortest route's worst stretch at a sensible detour.
 */
export function routeHazmat(random) {
    const { places, miles, people: exposed, stretches } = albanyRoads, from = integer(random, 0, places.length - 1), to = integer(random, 0, places.length - 1);
    if (from === to || distance(places[from], places[to]) < 50) return null;
    const shortest = cheapestRoute(albanyRoads, from, to, road => miles[road]);
    const cautious = leastCvarRoutes(albanyRoads, from, to, cautionLevels.map(level => level.trips));
    const routes = [shortest, ...cautious].map(({ roads, nodes, miles: total }) => {
        const path = [places[from]];
        roads.forEach((road, k) => { const line = albany.roads[road][0] === nodes[k] ? stretches[road] : [...stretches[road]].reverse(); path.push(...line.slice(1)); });
        const worst = roads.reduce((a, b) => (exposed[b] > exposed[a] ? b : a));
        return { roads, path, length: lengthOf(path), miles: total, worst, people: exposed[worst] };
    });
    // At least two visible changes of route, and no route that comes back.
    const shown = shownRoutes(routes.map(route => route.path));
    if (!shown || shown.length < 3) return null;
    if (routes.some((route, k) => k && route.people > routes[k - 1].people)) return null; // more caution never makes the worst stretch worse
    const [first, last] = [routes[0], routes.at(-1)];
    if (last.people > 0.6 * first.people || last.miles > 2.5 * first.miles || last.miles < first.miles + 0.5) return null;
    // The miles the cautious route adds: the difference of the two totals as the alt text rounds them, so that the numbers agree.
    const tenths = miles => Math.round(Number(milesText(miles)) * 10), added = milesText((tenths(last.miles) - tenths(first.miles)) / 10);

    // The shortest route, the four stops of the dial, then the truck.
    const opening = 0.2, drawing = 1.1, start = 2, pace = 1.5, moving = 0.3, fading = 0.2, building = 0.55, leaving = start + 4 * pace, driving = 2.6;
    const seconds = leaving + driving + 0.3;
    const stopTime = k => start + pace * k, stepAt = time => clamp(Math.floor((time - start) / pace), -1, 3);
    const newAt = k => shown.includes(k + 1); // whether stop k brings a visibly new route
    const highlight = road => stroke(through(stretches[road]), BLUE, 6.5) + stroke(through(stretches[road]), EMBER, 3.4);
    // A new route keeps the roads it shares with the one before and grows from where they part.
    const kept = routes.map((route, k) => {
        if (k < 2) return 0;
        let same = 0;
        while (same < route.roads.length && route.roads[same] === routes[k - 1].roads[same]) same++;
        return lengthOf(route.path.slice(0, 1 + sum(route.roads.slice(0, same).map(road => stretches[road].length - 1))));
    });
    const arrival = last.length - 19; // the truck stops with its nose at the destination ring

    return {
        alt: `A map of the hazmat network near Albany, New York, used in the lab's value-at-risk and CVaR studies. Brighter areas have more residents.`
            + ` The shortest route for a hazmat truck is ${milesText(first.miles)} miles, and ${peopleText(first.people)} people live within a mile of its worst stretch.`
            + ` A dial then asks for the least risk on the average trip, and then in the worst 1 in 100,000, 1 million and 10 million trips.`
            + ` As the planner guards against rarer, more severe accidents, the best route changes ${['', 'once', 'twice', 'three times'][shown.length - 1]}.`
            + ` The most cautious route is ${milesText(last.miles)} miles, and ${peopleText(last.people)} people live within a mile of its worst stretch.`
            + ` Every mile has the same accident chance, 1 in 2 million, and a trip has at most one accident.`,
        seconds,
        backdrop: albanyMap
            + stroke(`M${caution.x} ${caution.top}V${caution.top + 3 * caution.gap}`, MIST, 1.5)
            + cautionLevels.map((_, k) => dot(stopAt(k), 3.2, MIST)).join(''),
        draw(time) {
            const out = [], k = stepAt(time), done = time >= leaving, arrived = stopTime(Math.max(k, 0)) + moving;
            const fresh = k >= 0 && newAt(k), growth = !fresh ? 1 : steady(time, k ? arrived + fading : stopTime(0), building);
            // Earlier routes that looked different stay as thin gold traces, under the dashed shortest route.
            if (k >= 0) {
                for (const j of shown.filter(j => j <= k)) {
                    const fade = fresh && j === shown[shown.indexOf(k + 1) - 1] ? steady(time, arrived, fading) : 1;
                    out.push(stroke(through(routes[j].path), GOLD, 3 - 1.7 * fade, { opacity: 1 - 0.55 * fade }));
                }
            }
            const dashed = steady(time, opening, drawing);
            if (dashed) out.push(stroke(through(dashed < 1 ? along(first.path, dashed * first.length) : first.path), WHITE, 2, { 'stroke-dasharray': '4 4' }));
            const firstWorst = done ? eased(time, leaving, 0.4) : eased(time, opening + drawing, 0.4);
            if (firstWorst && (k < 0 || done)) out.push(element('g', { opacity: firstWorst }, highlight(first.worst)));
            if (k >= 0) {
                const route = routes[k + 1], reach = kept[k + 1] + growth * (route.length - kept[k + 1]);
                if (reach > 0) {
                    const line = growth < 1 ? along(route.path, reach) : route.path;
                    out.push(stroke(through(line), BLUE, 6), stroke(through(line), GOLD, 3));
                }
                if (growth === 1 && !done) out.push(highlight(route.worst));
            }
            out.push(square(places[from], 6), ringAt(places[to], 5.5, WHITE, 2.2));
            // The dial: the knob slides from stop to stop.
            if (k >= 0) {
                const knob = [caution.x, caution.top + caution.gap * (k ? k - 1 + smooth(time, stopTime(k), moving) : 0)];
                out.push(stroke(`M${caution.x} ${caution.top}V${short(knob[1])}`, GOLD, 2.5), dot(knob, 6.5, GOLD, { stroke: BLUE, 'stroke-width': 2, opacity: k ? 1 : eased(time, start, 0.3) }));
            }
            cautionLevels.forEach(({ name }, j) => out.push(label([caution.x + 15, caution.top + caution.gap * j + 5.5], name, { 'text-anchor': 'start', fill: k === j ? WHITE : MIST })));
            // The hazmat truck waits at the origin, then takes the last route.
            const gone = arrival * smooth(time, leaving, driving), line = along(last.path, Math.max(gone, 0.01));
            out.push(hazmatTruck(line.at(-1), heading(gone > 0 ? line : last.path.slice(0, 2))));
            return out.join('');
        },
        caption(time) {
            const k = stepAt(time);
            if (k < 0) return `Near Albany, NY, the shortest route has ${peopleText(first.people)} people near one stretch.`;
            if (time >= leaving) return `The cautious route adds ${added}\u00a0mi to avoid a stretch with ${peopleText(first.people)} people.`;
            const route = routes[k + 1];
            return `${k ? `Worst 1 in ${cautionLevels[k].trips.toLocaleString('en-US')} trips` : 'Least risk on average'}: ${peopleText(route.people)} people near the worst stretch.`;
        }
    };
}

/** The card's figure; its still poses the problem of `seed`, a trip from the map's northwest to east of its center. */
export const figure = { scenes: [routeHazmat], seed: 4 };
