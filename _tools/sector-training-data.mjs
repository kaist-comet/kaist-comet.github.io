// Training data for the two networks that work with cutting planes, from the solvers of the
// research figures. Run by _tools/train-sector-networks.py.
//
//     node _tools/sector-training-data.mjs cuts|choices COUNT SEED FILE

import { writeFileSync } from 'node:fs';
import * as solvers from '../lib/sector-solvers.js';

const [kind, count, seed, file] = process.argv.slice(2), random = solvers.randomizer(+seed), rows = [];
const integer = (low, high) => low + Math.floor(random() * (high - low + 1));
const pick = list => list[Math.floor(random() * list.length)];

/**
 * Relaxed routing plans, with the most violated capacity cut of each. A row has the number of
 * customers, the demand of 15 places in vehicle loads, 15 x 15 plan values, and the 15 labels.
 */
function cuts() {
    const places = 15, customers = integer(10, 14), at = Array.from({ length: customers + 1 }, () => [300 * random(), 220 * random()]);
    const D = at.map(p => at.map(q => solvers.distance(p, q))), demand = [0, ...Array.from({ length: customers }, () => integer(1, 9))];
    const capacity = Math.ceil(demand.reduce((a, b) => a + b) / (2.4 + 1.6 * random()));
    if (Math.max(...demand) > capacity) return;
    const relaxed = solvers.routingRelaxation(D, demand, capacity), size = set => set.toString(2).replaceAll('0', '').length;
    relaxed.cut((1 << customers) - 1);
    for (let round = 0; round < 60; round++) {
        const plan = relaxed.solve();
        if (!plan) return;
        const missing = solvers.violations(relaxed.edges, plan.x, demand, capacity), violated = [...missing.keys()].filter(set => missing[set] > 1e-3);
        if (!violated.length) return;
        const worst = violated.reduce((a, b) => (missing[b] > missing[a] + 1e-6 || (Math.abs(missing[b] - missing[a]) < 1e-6 && size(b) < size(a)) ? b : a));
        const row = new Float32Array(1 + places + places * places + places);
        row[0] = customers;
        demand.forEach((d, i) => { row[1 + i] = d / capacity; });
        relaxed.edges.forEach(([i, j], e) => { row[1 + places + i * places + j] = row[1 + places + j * places + i] = plan.x[e]; });
        for (let i = 1; i <= customers; i++) row[1 + places + places * places + i] = worst >> (i - 1) & 1;
        rows.push(row);
        relaxed.cut(random() < 0.5 ? worst : pick(violated)); // different cuts lead to different plans
        if (random() < 0.3) relaxed.cut(pick(violated));
    }
}

/**
 * Choices between four cutting planes at a corner of a polygon. A row has five numbers for each
 * cut (see `lookOf` in the solvers) and then the gap that is left after it: right away, with
 * weight 1/4, and after three more rounds, on average over six tries.
 */
function choices() {
    const corners = solvers.hull(Array.from({ length: 6 }, () => [0.1 + 9.5 * random(), 0.1 + 5.6 * random()])), turn = integer(0, 71) * 5 * Math.PI / 180;
    const cost = [Math.cos(turn), Math.sin(turn)], points = corners.length > 3 ? solvers.integerPoints(corners) : [];
    const top = list => Math.max(...list.map(p => cost[0] * p[0] + cost[1] * p[1])), best = top(points);
    if (!points.length || top(corners) - best < 0.15) return;
    solvers.cutRepeatedly(corners, cost, {
        rounds: 12, random,
        choose(looks, offers, { shape }) {
            if (offers.length === 4) {
                const gaps = offers.map(offer => {
                    const left = solvers.clip(shape, offer);
                    let later = 0;
                    for (let k = 0; k < 6; k++) {
                        const { steps, best: solved } = solvers.cutRepeatedly(left, cost, { rounds: 3, random });
                        if (!solved) later += top(steps.at(-1)?.shape ?? left) - best;
                    }
                    return later / 6 + 0.25 * (top(left) - best);
                });
                rows.push(Float32Array.from([...looks.flat(), ...gaps]));
            }
            return Math.floor(random() * offers.length);
        }
    });
}

while (rows.length < +count) ({ cuts, choices })[kind]();
writeFileSync(file, Buffer.concat(rows.slice(0, +count).map(row => Buffer.from(row.buffer))));
