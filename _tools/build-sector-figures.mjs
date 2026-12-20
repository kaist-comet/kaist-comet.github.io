#!/usr/bin/env node
// Tests the solvers behind the research figures against independent answers, then writes the
// finished, still version of each figure: the four cards of the home page and Research page
// (lib/sector-drawings.js) and the Other Research Areas cards (lib/area-drawings.js, with the
// checks of each figure in _tools/area-checks/<key>.mjs).
//
//     node _tools/build-sector-figures.mjs        (Node 22.7 or later, no packages)
//
// Output: _includes/sectors/*.html, used by _includes/research-sectors.html. Visitors see
// these before the script runs, without JavaScript, and in print.
// Jekyll ignores folders that start with an underscore, so this script is not published.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as networks from '../lib/sector-networks.js';
import * as solvers from '../lib/sector-solvers.js';
import { figures, HEIGHT, opening, pose, WIDTH } from '../lib/sector-drawings.js';
import * as maps from '../lib/sector-maps.js';
import { figures as areaFigures } from '../lib/area-drawings.js';
import { AREA, checkAreaSource, checkScene, labelBoxes } from './scene-checks.mjs';

const { distance } = solvers, random = solvers.randomizer(1);
const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));
const near = (a, b, gap = 1e-6) => assert.ok(Math.abs(a - b) <= gap, `${a} should equal ${b}`);
const integer = (low, high) => low + Math.floor(random() * (high - low + 1));
const sum = list => list.reduce((a, b) => a + b, 0);
const lengthOf = path => sum(path.slice(1).map((p, i) => distance(path[i], p)));

/** The best binary plan of a small problem with nonnegative rows, by trying all of them. */
function bestPlan(values, rows, limits) {
    let best = 0;
    for (let plan = 0; plan < 1 << values.length; plan++) {
        const total = row => sum(row.map((v, i) => (plan >> i & 1) * v));
        if (rows.every((row, r) => total(row) <= limits[r])) best = Math.max(best, total(values));
    }
    return best;
}

function permutations(list) {
    return list.length ? list.flatMap(v => permutations(list.filter(w => w !== v)).map(rest => [v, ...rest])) : [[]];
}

function checkTrees() {
    many(60, () => {
        const weights = many(10, () => integer(8, 40)), values = weights.map(w => w + integer(1, 14));
        const problem = { values, weights, capacity: Math.floor(sum(weights) / 2) };
        const best = bestPlan(values, [weights], [problem.capacity]), start = solvers.greedyKnapsack(problem);
        for (const options of [{}, { start }, { start, tight: true }]) {
            assert.equal(solvers.branchAndBound(problem, options).best, best, 'every version must find the optimum');
        }
    });
    many(60, () => {
        const values = many(8, () => integer(5, 20)), rows = many(4, () => many(8, () => (random() < 0.5 ? integer(1, 9) : 0)));
        const limits = rows.map(row => Math.floor(sum(row) / 2));
        assert.equal(solvers.searchBlock({ values, rows, limits }).best, bestPlan(values, rows, limits));
    });
}

function checkBlocks() {
    many(60, () => {
        const matrix = many(16, () => many(24, () => (random() < 0.1 ? 1 : 0))).filter(row => row.includes(1));
        for (const { relaxed, blocks } of solvers.findBlocks(matrix)) {
            const block = [];
            blocks.forEach(({ columns }, k) => columns.forEach(j => { assert.equal(block[j], undefined); block[j] = k; }));
            assert.equal(block.filter(k => k !== undefined).length, 24, 'every column belongs to one block');
            assert.equal(sum(blocks.map(({ rows }) => rows.length)) + relaxed.length, matrix.length, 'every row has its place');
            blocks.forEach(({ rows }, k) => rows.forEach(i => matrix[i].forEach((v, j) => assert.ok(!v || block[j] === k, 'blocks must not share columns'))));
        }
    });
}

/** Permutations: one kind at a time, by average position, and in the end blocks along the diagonal. */
function checkPermutations() {
    let runs = 0, revealed = 0;
    while (runs < 200) {
        const part = many(24, j => Math.floor(j / 8)), link = k => part.map(p => +((p === k || p === k + 1) && random() < 0.4));
        const tidy = [...many(15, i => part.map(p => +(p === Math.floor(i / 5) && random() < 0.5))), link(0), link(1)], order = solvers.shuffled(many(24, j => j), random);
        const matrix = solvers.shuffled(tidy, random).map(row => order.map(j => row[j]));
        if (matrix.some(row => sum(row) < 2) || many(24, j => sum(matrix.map(row => row[j]))).includes(0)) continue;
        runs++;
        const found = solvers.findBlocks(matrix, 0.45).at(-1), permuted = solvers.permuteIntoBlocks(matrix, found);
        if (!permuted) continue;
        revealed++;
        const { steps, order: along } = permuted, key = k => (k === steps.length - 1 || k % 2 === 0 ? 'rows' : 'columns');
        steps.forEach((step, k) => {
            for (const [list, size] of [[step.rows, 17], [step.columns, 24]]) assert.deepEqual([...list].sort((a, b) => a - b), many(size, i => i), 'a permutation');
            if (!k) return;
            const other = key(k) === 'rows' ? 'columns' : 'rows';
            assert.deepEqual(step[other], steps[k - 1][other], 'rows and columns do not move together');
            if (k === steps.length - 1) return;
            const mean = step[key(k)].map(v => { const at = step[other].flatMap((u, p) => ((other === 'columns' ? matrix[v][u] : matrix[u][v]) ? [p] : [])); return sum(at) / at.length; });
            assert.ok(mean.every((v, p) => !p || v >= mean[p - 1] - 1e-9), 'sorted by the average position of the entries');
        });
        // The finished picture: boxes along the diagonal hold all entries except those of the relaxed rows at the bottom.
        const { rows, columns } = steps.at(-1);
        let [down, across] = [0, 0];
        for (const { rows: { length: high }, columns: { length: wide } } of along.map(b => found.blocks[b])) {
            rows.slice(down, down + high).forEach(i => columns.forEach((j, p) => assert.ok(!matrix[i][j] || (p >= across && p < across + wide), 'outside the block')));
            [down, across] = [down + high, across + wide];
        }
        assert.deepEqual([...rows.slice(down)].sort(), [...found.relaxed].sort(), 'relaxed rows at the bottom');
    }
    assert.ok(revealed > 0.4 * runs, `permutations reveal the blocks in ${revealed} of ${runs} matrices`);
}

function checkCuts() {
    let runs = 0;
    while (runs < 1500) {
        const corners = solvers.hull(many(6, () => [0.1 + 10.9 * random(), 0.1 + 5.3 * random()]));
        if (!solvers.integerPoints(corners).length) continue;
        const turn = 2 * Math.PI * random(), cost = [Math.cos(turn), Math.sin(turn)], value = p => cost[0] * p[0] + cost[1] * p[1];
        const { points, steps, best } = solvers.cutRepeatedly(corners, cost, { random });
        for (const { cut, peak } of steps) {
            assert.ok(!solvers.isInteger(peak), 'only a fractional optimum is cut off');
            assert.ok(solvers.excess(cut, peak) > 0, 'a cut must remove the relaxed optimum');
            assert.ok(points.every(p => solvers.excess(cut, p) < 1e-6), 'a cut must keep every integer point');
        }
        if (best) near(value(best), Math.max(...points.map(value)), 1e-4);
        runs++;
    }
}

/** QAOA on a ring with enough nodes cuts (2p + 1) / (2p + 2) of the edges with p layers, a known result. */
function checkQaoa() {
    const ring = solvers.allCuts(many(8, i => [i, (i + 1) % 8]), 8);
    solvers.tuneQaoa(ring, 3).forEach((layers, p) => near(solvers.expectedCut(ring, solvers.qaoa(ring, layers)) / 8, (2 * p + 3) / (2 * p + 4), 2e-4));
    many(200, () => {
        const edges = solvers.pairs(4).filter(() => random() < 0.6), sizes = solvers.allCuts(edges, 5), depth = integer(1, 3);
        const chances = solvers.qaoa(sizes, many(depth, () => [6 * random(), 3 * random()]));
        near(sum([...chances]), 1);
        chances.forEach((p, s) => near(p, chances[31 - s])); // swapping the two sides changes nothing
    });
    // The circuit as it is drawn, gate by gate on the state of the qubits: H, then ZZ for every edge and Rx for every node.
    many(60, () => {
        const edges = solvers.pairs(4).filter(() => random() < 0.6), layers = many(integer(1, 3), () => [6 * random(), 3 * random()]);
        let state = many(32, s => [s ? 0 : 1, 0]);
        const turned = ([a, b], angle) => [a * Math.cos(angle) - b * Math.sin(angle), a * Math.sin(angle) + b * Math.cos(angle)];
        const onQubit = (i, mix) => { state = state.map((v, s) => mix(v, state[s ^ 1 << i], s >> i & 1)); };
        many(5, i => onQubit(i, (v, w, bit) => [0, 1].map(k => (w[k] + (bit ? -v[k] : v[k])) / Math.SQRT2)));
        for (const [gamma, beta] of layers) {
            for (const [i, j] of edges) state = state.map((v, s) => turned(v, (s >> i & 1) === (s >> j & 1) ? gamma / 2 : -gamma / 2));
            many(5, i => onQubit(i, ([a, b], [c, d]) => [a * Math.cos(beta) + d * Math.sin(beta), b * Math.cos(beta) - c * Math.sin(beta)]));
        }
        solvers.qaoa(solvers.allCuts(edges, 5), layers).forEach((p, s) => near(p, state[s][0] ** 2 + state[s][1] ** 2));
    });
}

/** With costs that grow with the square of the distance, filling the table from one corner is optimal. */
function checkTransport() {
    many(12, i => {
        const [m, n] = [integer(5, 14), integer(5, 20)], share = count => { const list = many(count, () => 0.1 + random()); return list.map(v => v / sum(list)); };
        const supply = share(m), demand = share(n), cost = supply.map((_, i) => demand.map((_, j) => ((i + 0.5) / m - (j + 0.5) / n) ** 2));
        const [left, open] = [[...supply], [...demand]];
        let best = 0, seen = null;
        for (let i = 0, j = 0; i < m && j < n;) {
            const load = Math.min(left[i], open[j]);
            best += load * cost[i][j];
            left[i] -= load;
            open[j] -= load;
            if (left[i] < open[j]) i++; else j++;
        }
        solvers.transportByPdhg({ cost, supply, demand }, { restart: i % 3 > 0, tolerance: 1e-5, most: 60000 }, (steps, plan, error) => { seen = { plan, error }; });
        assert.ok(seen.error <= 1e-5, 'PDHG must converge');
        near(sum(cost.flat().map((c, e) => c * seen.plan[e])), best, 1e-4);
        supply.forEach((v, i) => near(sum([...seen.plan.slice(i * n, (i + 1) * n)]), v, 1e-4));
        assert.ok(seen.plan.every(v => v >= 0));
    });
}

/** Diagrams and circuits must compute the function they come from, for every input. */
function checkDiagrams() {
    // Two functions and the number of nodes from "LLM-Driven Algorithm Design for Quantum Circuit Synthesis".
    const sf232 = ([a, b, c, d]) => b ^ c ^ d ^ (a & (b ^ c ^ (b & c) ^ (b & d))), mod5 = ([a, b, c, d]) => (a ^ c) & (b ^ d);
    for (const [f, order, nodes] of [[sf232, [2, 1, 0, 3], 8], [sf232, [3, 1, 0, 2], 8], [mod5, [0, 1, 2, 3], 9], [mod5, [2, 0, 3, 1], 6]]) {
        assert.equal(solvers.decisionDiagram(solvers.truthTable(f, 4), order).nodes.length, nodes);
    }
    assert.equal(solvers.synthesize(solvers.decisionDiagram(solvers.truthTable(mod5, 4), [2, 0, 3, 1]), 4).cost, 24);
    many(60, () => {
        const count = integer(3, 6), bits = many(1 << count, () => +(random() < 0.5)), table = solvers.truthTable(x => bits[sum(x.map((v, i) => v << i))], count);
        if (bits.every(bit => bit === bits[0])) return;
        const steps = solvers.reorder(table, solvers.shuffled(many(count, i => i), random));
        steps.forEach(({ order, diagram: { nodes, one, root }, circuit: { lines, gates, output, cost } }, k) => {
            assert.ok(!k || cost < steps[k - 1].circuit.cost);
            assert.equal(new Set(nodes.map(({ variable, high, low }) => `${variable} ${high} ${low}`)).size, nodes.length, 'equal nodes are shared');
            assert.equal(cost, sum(gates.map(({ controls }) => [1, 1, 5][controls.length])));
            const turns = gates.map(({ node }) => nodes.findIndex(({ f }) => f === node));
            assert.ok(turns.every((v, i) => v >= (i ? turns[i - 1] : 0)), 'the gates of one node after those of another');
            const byName = new Map(nodes.map(node => [node.f, node]));
            for (const { f, level, high, low } of nodes) {
                assert.ok(high !== low);
                for (const child of [high, low]) assert.ok(child === 0n || child === one || byName.get(child).level > level, `order ${order} of ${f}`);
            }
            bits.forEach((bit, input) => {
                let f = root;
                while (byName.has(f)) f = byName.get(f)[input >> byName.get(f).variable & 1 ? 'high' : 'low'];
                assert.equal(f === one, bit === 1, 'the diagram');
                const state = lines.map((value, i) => value ?? (input >> i & 1));
                for (const { controls, target } of gates) {
                    assert.ok(!controls.includes(target));
                    if (controls.every(i => state[i])) state[target] ^= 1;
                }
                assert.equal(state[output], bit, 'the circuit');
            });
        });
    });
}

/** The linear program against all corners, cuts against their definition, and the best routes against all plans. */
function checkRouting() {
    many(60, () => { // minimize cost * x subject to rows: a corner lies on as many constraints as there are variables
        const cost = many(3, () => integer(1, 9)), rows = many(5, () => [many(3, () => integer(-4, 4)), integer(-6, 12)]), program = solvers.linearProgram(cost);
        const all = [...rows, ...many(3, i => [many(3, k => (k === i ? -1 : 0)), 0])], det = ([a, b, c]) => a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
        let best = Infinity;
        all.forEach((p, i) => all.slice(i + 1).forEach((q, j) => all.slice(i + j + 2).forEach(r => {
            const matrix = [p, q, r].map(([a]) => a), size = det(matrix);
            if (Math.abs(size) < 1e-9) return;
            const x = many(3, k => det(matrix.map((a, n) => a.map((v, m) => (m === k ? [p, q, r][n][1] : v)))) / size);
            if (all.every(([a, b]) => sum(a.map((v, k) => v * x[k])) <= b + 1e-7)) best = Math.min(best, sum(cost.map((c, k) => c * x[k])));
        })));
        rows.forEach(([a, b], k) => { program.add(a, b); if (k === 2) program.solve(); }); // rows may also come later
        const found = program.solve();
        if (best === Infinity) assert.equal(found, null);
        else near(found.value, best);
    });
    many(25, () => {
        const count = 6, places = many(count + 1, () => [100 * random(), 100 * random()]), D = places.map(p => places.map(q => distance(p, q)));
        const demand = [0, ...many(count, () => integer(1, 9))], capacity = Math.max(9, Math.ceil(sum(demand) / (1.5 + 2 * random())));
        let shortest = Infinity; // all orders, split whenever the truck is full or earlier
        for (const order of permutations(many(count, i => i + 1))) {
            const cost = [0, ...many(count, () => Infinity)];
            for (let i = 0; i < count; i++) {
                for (let j = i + 1; j <= count && sum(order.slice(i, j).map(v => demand[v])) <= capacity; j++) {
                    cost[j] = Math.min(cost[j], cost[i] + lengthOf([0, ...order.slice(i, j), 0].map(v => places[v])));
                }
            }
            shortest = Math.min(shortest, cost[count]);
        }
        const { total, routes } = solvers.bestRoutes(D, demand, capacity);
        near(total, shortest);
        near(sum(routes.map(route => lengthOf(route.map(v => places[v])))), total);
        const relaxed = solvers.routingRelaxation(D, demand, capacity);
        let value = 0;
        for (let round = 0; round < 80; round++) {
            const plan = relaxed.solve(), missing = solvers.violations(relaxed.edges, plan.x, demand, capacity);
            assert.ok(plan.value >= value - 1e-6 && plan.value <= total + 1e-6, 'the bound rises, but not above the optimum');
            value = plan.value;
            many(count, i => near(sum(plan.x.filter((_, e) => relaxed.edges[e].includes(i + 1))), 2));
            for (let set = 1; set < 1 << count; set++) {
                const inside = i => i > 0 && set >> (i - 1) & 1, border = sum(plan.x.filter((_, e) => inside(relaxed.edges[e][0]) !== inside(relaxed.edges[e][1]) && (inside(relaxed.edges[e][0]) || inside(relaxed.edges[e][1]))));
                near(missing[set], 2 * Math.ceil(sum(demand.filter((_, i) => inside(i))) / capacity) - border);
            }
            const worst = missing.indexOf(Math.max(...missing));
            if (missing[worst] < 1e-6) break;
            relaxed.cut(worst);
        }
    });
}

/** The trained networks: correct use, and at least the quality that the captions speak of. */
function checkNetworks() {
    const rounds = { network: 0, random: 0 }, largest = list => list.indexOf(Math.max(...list));
    many(150, () => {
        const corners = solvers.hull(many(6, () => [0.1 + 9 * random(), 0.1 + 5.5 * random()])), turn = 2 * Math.PI * random(), cost = [Math.cos(turn), Math.sin(turn)];
        if (corners.length < 3 || !solvers.integerPoints(corners).length) return;
        const count = choose => solvers.cutRepeatedly(corners, cost, { rounds: 100, random, choose }).steps.length;
        rounds.network += count(looks => largest(looks.map(look => networks.scoreCut(look).at(-1)[0])));
        rounds.random += count(looks => integer(0, looks.length - 1));
    });
    assert.ok(rounds.network < 0.6 * rounds.random, `cuts: ${JSON.stringify(rounds)}`);

    const count = 13, found = [0, 0], sides = [], above = [];
    many(30, () => {
        const places = many(count + 1, () => [random(), 0.75 * random()]), D = places.map(p => places.map(q => distance(p, q)));
        const demand = [0, ...many(count, () => integer(1, 9))], capacity = Math.ceil(sum(demand) / (2.6 + random())), share = demand.map(d => d / capacity);
        const relaxed = solvers.routingRelaxation(D, demand, capacity);
        many(8, () => {
            const { x } = relaxed.solve(), missing = solvers.violations(relaxed.edges, x, demand, capacity), link = demand.map(() => demand.map(() => 0));
            relaxed.edges.forEach(([i, j], e) => { link[i][j] = link[j][i] = x[e]; });
            const worst = missing.indexOf(Math.max(...missing));
            if (missing[worst] < 1e-3) return;
            const likely = networks.nodeChances(share, link);
            many(count, i => sides.push((likely[i + 1] > 0.5) === Boolean(worst >> i & 1)));
            const groups = new Set(many(count, i => 1 << i)), sets = [];
            for (const { sets: [a, b], merged, chances } of networks.coarsen(share, link)) {
                assert.ok(groups.delete(a) && groups.delete(b) && merged === (a | b) && !(a & b), 'every step merges two groups');
                assert.ok(chances.every(p => p >= 0 && p <= 1));
                groups.add(merged);
                sets.push(a, b, merged);
            }
            found[0]++;
            found[1] += sets.some(set => missing[set] > 1e-3);
            relaxed.cut(worst);
        });
        const policy = networks.routePolicy(places, share), steps = networks.buildRoutes(places, share, policy, largest);
        let load = 0;
        for (const { from, to, chances } of steps) {
            near(sum(chances), 1);
            load = to ? load + demand[to] : 0;
            assert.ok(load <= capacity && from !== to && chances[to] > 0, 'trucks may not be overloaded');
        }
        assert.deepEqual(steps.map(({ to }) => to).filter(Boolean).sort((a, b) => a - b), many(count, i => i + 1), 'every customer once');
        above.push(sum(steps.map(({ from, to }) => D[from][to])) / solvers.bestRoutes(D, demand, capacity).total);
    });
    assert.ok(found[1] > 0.85 * found[0], `the network found a violated cut in ${found[1]} of ${found[0]} plans`);
    const right = sides.filter(Boolean).length / sides.length; // random merging also finds cuts, so look at the customers too
    assert.ok(right > 0.7, `the network puts ${right} of the customers on the right side of the most violated cut`);
    assert.ok(Math.min(...above) > 1 - 1e-9 && sum(above) / above.length < 1.1, `routes: ${sum(above) / above.length} times the optimum`);
}

/** Check what visitors see when a score is close to the target or a truck makes a single stop. */
function checkLearningFigures() {
    const [cuts, groups, routes] = figures['cutting-plane'].scenes;
    const example = (make, seed) => pose(make, solvers.randomizer(seed));
    for (const seed of [1, 3, 7]) {
        const scene = example(cuts, seed);
        let shown = 0;
        for (let t = 0; t < scene.seconds; t += 0.2) {
            const plane = scene.draw(t).split('<circle', 1)[0];
            const lines = [...plane.matchAll(/<path d="([^"]+)" fill="none" stroke="(?:#fff|#b4c0db)"/g)].map(m => m[1]);
            if (!lines.length) continue;
            shown++;
            assert.equal(new Set(lines).size, 4, 'each score bar needs a distinct candidate line');
        }
        assert.ok(shown > 0);
    }
    assert.match(example(cuts, 3).caption(10.1), /over 99%/); // 99.645% of the original gap
    assert.match(example(groups, 27).caption(4), /model counts 0\.5 trips.*at least 3/);
    assert.match(example(groups, 4).draw(Infinity), /<path d="M[\d. ]+L[\d. ]+M[\d. ]+L[\d. ]+" fill="none" stroke="#f4ae33"/);

    // A customer with demand 9 cannot fit in a truck with capacity 8.
    for (const make of [groups, routes]) assert.equal(make(solvers.randomizer(1616124479)), null);
    assert.throws(() => networks.routePolicy([[0, 0], [1, 0]], [0, 9 / 8]), RangeError);
    assert.equal(solvers.bestRoutes([[0, 1], [1, 0]], [0, 9], 8).total, Infinity);
    assert.match(example(routes, 8).caption(Infinity), /matches the shortest/);
    assert.match(example(routes, 62).caption(Infinity), /0\.3% longer/); // 1135.819 versus 1132.943
    assert.match(example(routes, 72).caption(Infinity), /less than 0\.1% longer/);
}

function checkRoads() {
    for (const map of [maps.daejeon, maps.naju]) {
        const network = solvers.roadNetwork(map), { places, links } = network;
        many(12, () => {
            const from = integer(0, places.length - 1), { length, trace } = solvers.shortestPaths(network, from);
            links.forEach((list, v) => list.forEach(link => assert.ok(length[link.to] <= length[v] + link.length + 1e-6, 'no shortcut may be left')));
            many(20, () => {
                const to = integer(0, places.length - 1), path = trace(to);
                near(lengthOf(path), length[to], 1e-3); // finite, so every place can be reached
                assert.deepEqual([path[0], path.at(-1)], [places[from], places[to]]);
            });
        });
    }
}

function checkTruckAndDrone() {
    many(40, i => {
        const stops = many(i % 2 ? 7 : 12, () => [WIDTH * random(), HEIGHT * random()]);
        const road = stops.map(p => stops.map(q => Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1])));
        const air = stops.map(p => stops.map(q => distance(p, q) / 2)), shortest = solvers.shortestTour(road);
        if (i % 2) {
            const tours = permutations([1, 2, 3, 4, 5, 6]).map(order => [0, ...order, 0]);
            near(shortest, Math.min(...tours.map(tour => sum(tour.slice(1).map((j, k) => road[tour[k]][j])))));
        }
        const { legs, time } = solvers.planTruckAndDrone(road, air, { random });
        const served = legs.flatMap(({ stops, customer }) => [...stops.slice(1), ...(customer === null ? [] : [customer])]);
        assert.deepEqual(served.sort((a, b) => a - b), stops.map((_, k) => k), 'every stop is served once');
        let clock = 0, at = 0;
        for (const { start, end, stops: [first, ...rest], customer } of legs) {
            near(start, clock);
            assert.equal(first, at, 'the truck continues where it stopped');
            let truck = 0, here = first;
            for (const next of rest) [truck, here] = [truck + road[here][next], next];
            near(end - start, Math.max(truck, customer === null ? 0 : air[first][customer] + air[customer][here]));
            [clock, at] = [end, here];
        }
        near(clock, time);
        assert.ok(time < shortest + 1e-6, 'the drone must not slow down the truck');
    });
}

function checkPatrol() {
    // Canadian National Fire Database, Alberta, July 2006–2025. These six counts do not fit in one base-36 digit.
    assert.deepEqual(maps.alberta.overflow, [[32, 94, 78], [32, 96, 56], [32, 98, 67], [33, 98, 36], [35, 102, 50], [36, 116, 43]]);
    const scene = pose(figures.mobility.scenes[2], solvers.randomizer(30)); // includes the square with 78 fires
    assert.match(scene.alt, /\b164 of 181\b/);
    assert.match(scene.caption(Infinity), /\b91%/);

    many(12, () => {
        const cells = many(49, i => [i % 7, Math.floor(i / 7)]), risk = cells.map(() => (random() < 0.5 ? integer(1, 9) : 0));
        const range = 14, { routes, seen } = solvers.planPatrol(cells, risk, 24, { range, random });
        const look = routes => new Set(routes.flatMap(route => route.slice(1).flatMap((j, k) => solvers.seenBetween(cells, cells[route[k]], cells[j]))));
        const score = routes => sum([...look(routes)].map(i => risk[i])), fits = route => lengthOf(route.map(i => cells[i])) <= range + 1e-9;
        near(score(routes), seen);
        assert.ok(routes.every(route => route[0] === 24 && route.at(-1) === 24 && fits(route)), 'every drone returns within its range');
        many(300, () => {
            const trial = many(2, () => { // a random plan within the range
                let route = [24, 24];
                for (let tries = 0; tries < 12; tries++) {
                    const longer = route.toSpliced(integer(1, route.length - 1), 0, integer(0, 48));
                    if (fits(longer)) route = longer;
                }
                return route;
            });
            assert.ok(score(trial) <= seen, 'no random plan may see more');
        });
    });
}

/** The least total of nonnegative u with a*u >= b for all rows, from every corner of that region. */
function leastTotal(rows, size) {
    const corner = list => { // Gaussian elimination
        const M = list.map(([a, b]) => [...a, b]);
        for (let c = 0; c < size; c++) {
            const p = M.findIndex((row, i) => i >= c && Math.abs(row[c]) > 1e-9);
            if (p < 0) return null;
            [M[c], M[p]] = [M[p], M[c]];
            M.forEach((row, i) => { if (i !== c) M[i] = row.map((v, j) => v - row[c] / M[c][c] * M[c][j]); });
        }
        return M.map((row, i) => row[size] / row[i]);
    };
    const all = [...rows, ...many(size, i => [many(size, j => +(i === j)), 0])];
    let best = Infinity;
    (function choose(list, next) {
        if (list.length === size) {
            const u = corner(list);
            if (u && all.every(([a, b]) => sum(a.map((v, i) => v * u[i])) >= b - 1e-7)) best = Math.min(best, sum(u));
            return;
        }
        for (let i = next; i < all.length; i++) choose([...list, all[i]], i + 1);
    })([], 0);
    return best;
}

function checkPayments() {
    let paid = 0;
    many(40, () => {
        const count = 4, places = many(count + 1, () => [10 * random(), 10 * random()]), D = places.map(p => places.map(q => distance(p, q)));
        const revenue = many(count, () => 1 + 4 * random()), access = many(count, () => 0.05 + random()), [limit, perDistance, keep, days] = [17, 0.4, 0.6, 2];
        const budget = 3 + 6 * random(), members = set => many(count, i => i).filter(i => set >> i & 1);
        const profit = many(1 << count, set => {
            const far = Math.min(...permutations(members(set)).map(order => lengthOf([0, ...order.map(i => i + 1), 0].map(i => places[i]))));
            return far > limit ? -Infinity : sum(members(set).map(i => revenue[i])) - perDistance * far;
        });
        const payments = many(1 << count, set => {
            if (profit[set] === -Infinity) return Infinity;
            const rows = profit.flatMap((v, rival) => (v === -Infinity ? [] : [[members(set).map(i => +!(rival >> i & 1)), v - profit[set]]]));
            return set ? leastTotal(rows, members(set).length) : (Math.max(...profit) > 1e-9 ? Infinity : 0);
        });
        const plan = solvers.planPayments({ D, revenue, perDistance, limit, access, keep, days, budget });
        near(profit[plan.alone.set], Math.max(...profit));
        const collected = access.map(v => days * v);
        let left = budget;
        plan.days.forEach(({ set, total, pay, tour }, day) => {
            near(total, payments[set]);
            assert.deepEqual(tour.slice(1, -1).map(i => i - 1).sort(), members(set), 'the tour visits the stops of its set');
            const income = rival => profit[rival] + sum(members(rival).map(i => pay.get(i) ?? 0));
            assert.ok(profit.every((_, rival) => income(rival) <= income(set) + 1e-6), 'no other route may pay the vendor more');
            const worth = sum(many(days - day, k => keep ** k)), welfare = chosen => sum(collected.map((v, i) => Math.log(v + (chosen >> i & 1) * worth)));
            const affordable = payments.flatMap((v, rival) => (v <= left / (days - day) + 1e-7 ? [welfare(rival)] : []));
            near(welfare(set), Math.max(...affordable));
            members(set).forEach(i => { collected[i] += worth; });
            left -= total;
            paid += total > 1e-6;
        });
        assert.ok(left > -1e-6, 'the budget must hold');
    });
    assert.ok(paid > 15, `only ${paid} days with payments were tested`);
}

/** Relaxations against all 0-1 plans: exact subproblems, and bounds that never exceed the optimum. */
function checkRelaxations() {
    let reached = 0;
    many(60, () => {
        const jobs = many(4, j => j), machines = [0, 1, 2], load = many(3, () => many(4, () => integer(2, 9)));
        const cost = many(3, () => many(4, () => integer(5, 30))), room = load.map(row => Math.floor(0.45 * sum(row))), problem = { cost, load, room };
        const freeJobs = jobs.filter(() => random() < 0.5), freeMachines = machines.filter(() => random() < 0.5);
        const prices = many(3, () => many(4, () => 20 * random() - 12)); // reduced costs of any sign
        jobs.forEach(j => { // some machines cannot do some jobs
            const m = integer(0, 5);
            if (m < 3) [cost[m][j], prices[m][j], load[m][j]] = [Infinity, Infinity, 0];
        });
        let target = Infinity, relaxed = Infinity;
        for (let plan = 0; plan < 1 << 12; plan++) {
            const on = (m, j) => plan >> (4 * m + j) & 1, total = c => sum(machines.flatMap(m => jobs.map(j => (on(m, j) ? c[m][j] : 0))));
            const once = j => on(0, j) + on(1, j) + on(2, j) === 1, fits = m => sum(jobs.map(j => on(m, j) * load[m][j])) <= room[m];
            if (jobs.every(once) && machines.every(fits)) target = Math.min(target, total(cost));
            if (jobs.every(j => freeJobs.includes(j) || once(j)) && machines.every(m => freeMachines.includes(m) || fits(m))) relaxed = Math.min(relaxed, total(prices));
        }
        assert.equal(solvers.bestAssignment(problem), target);
        near(solvers.solveRelaxed(problem, prices, freeJobs, freeMachines).value, relaxed);
        if (target === Infinity) return;
        const steps = solvers.relaxation(problem, { jobs: freeJobs, machines: freeMachines }, target, 5000), floor = steps[0].bound - 1;
        steps.forEach(({ used, bound }, i) => {
            assert.ok(bound <= target + 1e-6, 'a lower bound may not exceed the optimum');
            assert.ok(!i || (used > steps[i - 1].used && bound >= steps[i - 1].bound));
        });
        reached += steps.at(-1).bound > target - 1e-6;
        const at = effort => steps.reduce((best, { used, bound }) => (used <= effort ? bound - floor : best), 0);
        near(solvers.boundScore(steps, floor, target, 5000), sum(many(5000, k => at(k + 0.5))) / 5000 / (target - floor), 1e-3);
    });
    assert.ok(reached > 10, 'some relaxations must close the gap');
    // A machine that cannot do any job has no loads, and must not spoil the prices of the others.
    const idle = { cost: [[22, 11, 9, 24], [Infinity, Infinity, Infinity, Infinity], [11, 30, 9, 10]], load: [[6, 6, 2, 9], [0, 0, 0, 0], [2, 7, 5, 6]], room: [10, 14, 9] };
    assert.equal(solvers.bestAssignment(idle), 41);
    for (const machines of [[], [0, 1, 2]]) {
        const steps = solvers.relaxation(idle, { jobs: [2, 3], machines }, 41, 5000);
        assert.ok(steps.length > 1 && steps.every(({ bound }) => bound <= 41 + 1e-6));
    }
}

/** Replays factories step by step: robots, loads and machines have to keep all the rules. */
function checkFactory() {
    const { floor } = solvers, docks = [...floor.homes, ...floor.stock, ...floor.slots], open = floor.aisle.flatMap((aisle, v) => (aisle || docks.includes(v) ? [v] : []));
    for (const v of open) for (const u of floor.beside[v]) assert.ok(floor.beside[u].includes(v) && [1, floor.columns].includes(Math.abs(u - v)));
    many(150, () => {
        const jobs = many(integer(3, 5), () => solvers.shuffled([0, 1, 2, 3, 4], random).slice(0, 3).map(machine => ({ machine, time: integer(6, 11) })));
        const layouts = solvers.improveLayout(jobs, solvers.shuffled([0, 1, 2, 3, 4, 5], random).slice(0, 5)), layout = layouts.at(-1);
        layouts.forEach((slots, i) => {
            assert.equal(new Set(slots).size, 5, 'one machine per slot');
            assert.ok(!i || solvers.haul(jobs, slots) < solvers.haul(jobs, layouts[i - 1]));
        });
        for (let a = 0; a < 5; a++) {
            for (let slot = 0; slot < 6; slot++) {
                const trial = layout.map(v => (v === slot ? layout[a] : v));
                trial[a] = slot;
                assert.ok(solvers.haul(jobs, trial) >= solvers.haul(jobs, layout), 'no exchange may help any more');
            }
        }
        const { operations, robots, finish, loadedDistance } = solvers.runFactory(jobs, layout, { random });
        assert.equal(finish, Math.max(...operations.map(({ end }) => end)));
        const midpoint = (way, t) => {
            const x = v => v % floor.columns, y = v => Math.floor(v / floor.columns);
            return [x, y].map(f => (f(way[t]) + f(way[t + 1])) / 2);
        };
        for (let t = 0; t < finish; t++) {
            robots.forEach(({ way }, r) => {
                assert.ok(way[t] === way[t + 1] || floor.beside[way[t]].includes(way[t + 1]), 'robots move one cell at a time');
                assert.ok(open.includes(way[t]));
                robots.slice(0, r).forEach(other => {
                    assert.notEqual(way[t], other.way[t], 'two robots in one cell');
                    assert.ok(way[t] !== other.way[t + 1] || way[t + 1] !== other.way[t], 'two robots change places');
                    const [x, y] = midpoint(way, t), [u, v] = midpoint(other.way, t);
                    assert.ok(Math.max(Math.abs(x - u), Math.abs(y - v)) >= 1, 'robots overlap while turning');
                });
            });
        }
        const loads = robots.flatMap(({ way, loads }, r) => loads.map(load => ({ ...load, way, r })));
        const moved = ({ way, start, end }) => way.slice(start, end).filter((v, k) => v !== way[start + k + 1]).length;
        assert.equal(loadedDistance, sum(loads.map(moved)));
        assert.ok(loadedDistance >= solvers.haul(jobs, layout));
        jobs.forEach((job, j) => {
            const steps = operations.filter(op => op.job === j), trips = loads.filter(load => load.job === j).sort((a, b) => a.start - b.start);
            assert.equal(trips.length, job.length);
            steps.forEach(({ machine, delivered, start, end }, k) => {
                const { way, start: picked, end: dropped } = trips[k], from = k ? floor.slots[layout[job[k - 1].machine]] : floor.stock[j % 2];
                assert.ok(machine === job[k].machine && end - start === job[k].time && delivered === dropped && start >= dropped);
                assert.ok(picked - 1 >= (k ? steps[k - 1].end : 0), 'a job may leave only when it is done');
                assert.ok(way[picked - 1] === from && way[picked] === from && way[dropped] === floor.slots[layout[machine]]);
            });
        });
        const apart = (list, name) => list.sort((a, b) => a.start - b.start).forEach((op, i) => assert.ok(!i || op.start >= list[i - 1].end, name));
        many(5, m => apart(operations.filter(({ machine }) => machine === m), 'one job per machine'));
        robots.forEach((_, r) => apart(loads.filter(load => load.r === r), 'one load per robot'));
    });
}

function checkMobilityFigures() {
    const [delivery, factory, , vendor] = figures.mobility.scenes;
    const example = (make, seed) => pose(make, solvers.randomizer(seed));
    assert.match(example(delivery, 3).caption(Infinity), /delivery time .*51%/);
    const amounts = text => [...text.matchAll(/₩([\d,]+)/g)].map(m => Number(m[1].replaceAll(',', '')));
    for (const seed of [1, 3, 4, 43, 61]) {
        const shop = example(factory, seed);
        const [after, before, end, start] = shop.alt.match(/\d+/g).map(Number);
        const saved = (a, b) => Math.round(100 * (a - b) / a);
        assert.deepEqual(shop.caption(Infinity).match(/\d+/g).map(Number), [saved(before, after), saved(start, end)]);

        const scene = example(vendor, seed);
        const totals = [5, 8, 11].map(time => {
            const payments = amounts(scene.draw(time)), [daily] = amounts(scene.caption(time));
            assert.ok(payments.length && sum(payments) === daily, 'all stop payments add up to the daily subsidy');
            return daily;
        });
        assert.match(scene.caption(5), /profits tie/);
        assert.deepEqual(amounts(scene.caption(Infinity)), [sum(totals)]);
        assert.deepEqual(amounts(scene.draw(Infinity)), [], 'the final map covers all three days');
        if (seed === 4) assert.deepEqual(amounts(scene.draw(5)).sort(), [1828, 2348]);
    }
}

/** Finished search trees need distinct nodes. Partial relaxation scores must match the shaded area. */
function checkAgenticFigures() {
    const [revise, split, score] = figures.agentic.scenes;
    const example = (make, seed) => pose(make, solvers.randomizer(seed));
    for (const make of [revise, split]) {
        for (const seed of [...many(20, i => i + 1), 61, 84]) {
            const drawing = example(make, seed).draw(Infinity);
            const nodes = [...drawing.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"([^>]*)/g)]
                .map(([, x, y, r, rest]) => ({ at: [+x, +y], radius: +r + Number(rest.match(/stroke-width="([\d.]+)"/)?.[1] ?? 0) / 2 }));
            assert.ok(nodes.length > 30, 'search trees must be visible');
            nodes.forEach(({ at, radius }, i) => {
                for (const other of nodes.slice(0, i)) assert.ok(distance(at, other.at) > radius + other.radius, 'tree nodes overlap');
            });
        }
    }
    const openingTree = example(revise, 2);
    assert.match(openingTree.caption(Infinity), /\b171\b/);
    assert.deepEqual([...openingTree.draw(Infinity).matchAll(/>(\d+) nodes</g)].map(m => +m[1]), [47, 25, 19]);

    for (const seed of [2, 155, 178]) {
        const scene = example(score, seed);
        const [left, top, right] = scene.backdrop.match(/M(\d+) (\d+)H(\d+)"[^>]*stroke-dasharray/).slice(1).map(Number);
        for (const time of [...many(40, i => scene.seconds * i / 40), Infinity]) {
            const drawing = scene.draw(time);
            const scores = [...drawing.matchAll(/<text [^>]*fill="([^"]+)"[^>]*>([\d.]+)<\/text>/g)];
            // Gold marks the leader. The last white number belongs to the trial still in progress.
            const areas = [...drawing.matchAll(/<path d="(M[\d. L]+)V([\d.]+)H[\d.]+Z" fill="([^"]+)"/g)];
            if (scores.length) assert.ok(areas.length);
            for (const [, path, bottom, color] of areas) {
                const points = path.slice(1).split('L').map(point => point.split(' ').map(Number));
                const area = sum(points.slice(1).map(([x, y], i) => (x - points[i][0]) * (bottom - y)));
                near(+scores.findLast(m => m[1] === color)[2], area / (right - left) / (bottom - top), 0.0051);
            }
        }
    }
}

/** The numbers in the captions must agree with the rendered SVG, even after thinning the curves. */
function checkEmergingFigures() {
    const [cut, transport, diagram] = figures.emerging.scenes;
    const example = (make, seed) => pose(make, solvers.randomizer(seed));
    const counts = text => text.replaceAll(',', '').match(/\d+/g).map(Number);
    for (let seed = 1; seed <= 200; seed++) {
        const circuit = example(cut, seed), final = circuit.draw(Infinity);
        const bars = [...final.matchAll(/<rect [^>]*height="([\d.]+)"/g)].map(m => +m[1]);
        near(sum(bars), 54, 0.04); // All probabilities together fill the same 100% scale.
        near(100 * bars.at(-1) / 54, counts(circuit.caption(Infinity))[0], 0.51);
        assert.equal((final.match(/stroke="#f4ae33"/g) ?? []).length, bars.length - 1, 'cut edges');

        const plan = example(transport, seed), [quick, plain] = counts(plan.caption(Infinity));
        const ends = time => [...plan.draw(time).matchAll(/<path d="(M[^"]+)" fill="none"/g)]
            .map(m => m[1].split(/[ML]/).at(-1).split(' ').map(Number));
        const [[right, standardError], [gold, restartedError]] = ends(Infinity);
        const [left, target, limit] = plan.backdrop.match(/M(\d+) ([\d.]+)H(\d+)"[^>]*stroke-dasharray/).slice(1).map(Number);
        near(right, limit);
        near(gold, left + (limit - left) * quick / plain, 0.01);
        assert.ok(standardError >= target && restartedError >= target, 'both traces must reach the dashed target');
        const [step] = counts(plan.caption(6));
        for (const [x] of ends(6)) near(x, left + (limit - left) * step / plain, 0.01);

        const bdd = example(diagram, seed);
        for (const time of [0, Infinity]) {
            const drawing = bdd.draw(time);
            const nodes = [...drawing.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="8" fill="#3d5285"/g)];
            const branches = [...drawing.matchAll(/<path d="M[\d. ]+(C[\d. C]+)"/g)];
            assert.equal(branches.length, 2 * nodes.length);
            for (const [, path] of branches) {
                // Every internal waypoint lies on a skipped level, outside any node there.
                for (const segment of path.split('C').slice(1, -1)) {
                    const [x, y] = segment.split(' ').slice(-2).map(Number);
                    assert.ok(nodes.every(([, cx, cy]) => +cy !== y || Math.abs(+cx - x) >= 12));
                }
            }
        }
    }
    assert.match(example(cut, 9).caption(Infinity), /13% at random/); // 4 of 32 assignments
    // At step 855 the fifth cell of row four is a shade lighter than at step 850.
    assert.match(example(transport, 57).draw(Infinity), /M86\.5 78h[^"]+"[^>]*opacity="0\.4"/);
}

/** The rules in scene-checks.mjs reject what they should. */
function checkTheChecks() {
    const tidy = Object.defineProperty(random => {
        const x = (40 + 400 * random()).toFixed(2);
        return { seconds: 6, backdrop: '', alt: `A dot at ${x}.`, caption: () => `A dot at ${x}.`,
            draw: time => `<circle cx="${x}" cy="120" r="${Math.min(time, 6)}" fill="#fff"/>` };
    }, 'name', { value: 'tidy' });
    const broken = (name, change) => Object.defineProperty(random => change(tidy(random)), 'name', { value: name });
    const rejects = (make, message) => assert.throws(() => checkScene(make, solvers.randomizer(3), { area: true }), message);

    checkScene(tidy, solvers.randomizer(3), { area: true });
    rejects(broken('wordy', s => ({ ...s, caption: () => 'x'.repeat(73) })), /too long/);
    rejects(broken('undrawn', s => ({ ...s, draw: () => '<circle cx="NaN"/>' })), /undrawn at/);
    rejects(broken('quoted', s => ({ ...s, alt: 'A "dot".' })), /quotes/);
    rejects(broken('plural', s => ({ ...s, caption: () => 'Now 1 stations are open.' })), /1 stations/);
    rejects(broken('wide', s => ({ ...s, draw: t => s.draw(t) + '<text x="470" y="100" class="sector-label">Far right</text>' })), /outside the frame/);
    rejects(broken('heavy', s => ({ ...s, draw: () => `<g>${' '.repeat(25001)}</g>` })), /characters/);
    let calls = 0;
    rejects(broken('fickle', s => ({ ...s, alt: `${s.alt} Try ${++calls}.` })), /same seed/);

    assert.throws(() => checkAreaSource('const r = Math.random();'), error => /line 1: Math\.random/.test(error.message) && !/en-US/.test(error.message));
    assert.throws(() => checkAreaSource('\nconst t = Date.now();'), error => /line 2: Date/.test(error.message) && !/en-US/.test(error.message));
    assert.throws(() => checkAreaSource('const t = performance.now();'), error => /performance\.now/.test(error.message) && !/en-US/.test(error.message));
    assert.throws(() => checkAreaSource('n.toLocaleString()'), /toLocaleString/);
    checkAreaSource("n.toLocaleString('en-US')");

    const boxes = labelBoxes('<g transform="translate(5 5)"><text x="1" y="1">skip</text></g>'
        + '<text x="240" y="120" text-anchor="middle" class="sector-label">abcd</text>');
    assert.equal(boxes.length, 1, 'text inside a transformed group is skipped');
    const abcd = 19 * (524 + 570 + 477 + 570) / 1000; // Lato Bold advances
    near(boxes[0].right - boxes[0].left, abcd);
    near(boxes[0].left, 240 - abcd / 2); // centered, as the label helper draws it
}

/** Many random rounds of every current scene: complete drawings, short captions, a steady pace. */
let slowestCurrentTry = 0;
function checkScenes() {
    for (const [name, { scenes }] of Object.entries(figures)) {
        for (const make of scenes) {
            const { medianPose, slowestPose, slowestTry } = checkScene(make, random);
            slowestCurrentTry = Math.max(slowestCurrentTry, slowestTry);
            console.log(`  ${name}, ${make.name}: posed and solved in ${medianPose.toFixed(0)} ms, at most ${slowestPose.toFixed(0)} ms; slowest try ${slowestTry.toFixed(0)} ms`);
        }
    }
}

/** The figures of the Other Research Areas cards: their own checks, then the shared rules, which are stricter. */
async function checkAreaFigures() {
    assert.ok(slowestCurrentTry > 0, 'checkScenes must run before checkAreaFigures: the limit comes from the slowest current try');
    const limit = AREA.tryFactor * slowestCurrentTry;
    for (const [key, figure] of Object.entries(areaFigures)) {
        checkAreaSource(readFileSync(new URL(`../lib/areas/${key}.js`, import.meta.url), 'utf8'));
        // The opening is timed cold, first of all: the browser pays the lazy one-time work (trip paths, say) in one idle callback.
        const begin = performance.now();
        opening(figure);
        const took = performance.now() - begin;
        assert.ok(took <= limit, `${key}: posing the still took ${took.toFixed(1)} ms, more than ${limit.toFixed(1)} ms`);
        const { checks } = await import(`./area-checks/${key}.mjs`);
        for (const check of checks) {
            check();
            console.log(`passed ${key}: ${check.name}`);
        }
        for (const make of figure.scenes) {
            const report = checkScene(make, solvers.randomizer(1), { area: true });
            assert.ok(report.slowestTry <= limit, `${make.name}: a try took ${report.slowestTry.toFixed(1)} ms, more than ${limit.toFixed(1)} ms`);
            console.log(`  ${key}, ${make.name}: try ${report.slowestTry.toFixed(1)} ms at most, draw ${report.drawMean.toFixed(3)} ms, frame ${report.largestFrame}, backdrop ${report.largestBackdrop}`);
        }
        console.log(`  ${key}, opening: ${took.toFixed(1)} ms`);
    }
}

for (const check of [checkTrees, checkBlocks, checkPermutations, checkCuts, checkQaoa, checkTransport, checkDiagrams, checkRouting, checkNetworks,
    checkRoads, checkTruckAndDrone, checkPatrol, checkPayments, checkRelaxations, checkFactory,
    checkAgenticFigures, checkLearningFigures, checkEmergingFigures, checkMobilityFigures, checkTheChecks, checkScenes]) {
    check();
    console.log(`passed ${check.name}`);
}

await checkAreaFigures();

const folder = new URL('../_includes/sectors/', import.meta.url);
mkdirSync(folder, { recursive: true });

/** Writes the still version of one figure. */
function writeStill(name, figure) {
    const { alt, backdrop, draw, caption } = opening(figure);
    const svg = body => `<svg viewBox="0 0 ${WIDTH} ${HEIGHT}" aria-hidden="true" focusable="false">${body}</svg>`;
    const html = `<!-- Written by _tools/build-sector-figures.mjs. Edit that script, not this file. -->
<figure class="sector-card__figure">
<div class="sector-card__stage" role="img" aria-label="${alt}">
${svg(backdrop)}
${svg(draw(Infinity))}
</div>
<figcaption class="sector-card__caption">${caption(Infinity)}</figcaption>
</figure>
`;
    writeFileSync(new URL(`${name}.html`, folder), html);
    console.log(`wrote ${name}.html ${(html.length / 1000).toFixed(1)} KB: ${caption(Infinity)}`);
}

for (const registry of [figures, areaFigures]) {
    for (const [name, figure] of Object.entries(registry)) writeStill(name, figure);
}
