// Solvers behind the research figures on the home page (see sector-figures.js).
// Nothing here touches the page, so _tools/build-sector-figures.mjs can test it in Node.

const EPS = 1e-9;

export const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);

/** Repeatable random numbers in [0, 1) (mulberry32). */
export function randomizer(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let z = Math.imul(state ^ (state >>> 15), state | 1);
        z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
        return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
    };
}

/* ---------------------------------------- 1. Branch-and-bound for a 0-1 knapsack */

const byRatio = ({ values, weights }) =>
    [...values.keys()].sort((i, j) => values[j] / weights[j] - values[i] / weights[i]);

/** Value of the plan that packs items greedily by value per weight. */
export function greedyKnapsack(problem) {
    let room = problem.capacity, total = 0;
    for (const i of byRatio(problem)) {
        if (problem.weights[i] <= room) {
            room -= problem.weights[i];
            total += problem.values[i];
        }
    }
    return total;
}

/**
 * Depth-first search. Every node records why it was kept or stopped.
 *   start  value of a plan known in advance, 0 if there is none
 *   tight  use the Martello-Toth bound, which is at least as strong as the LP bound
 */
export function branchAndBound(problem, { start = 0, tight = false } = {}) {
    const { values, weights, capacity } = problem;
    const order = byRatio(problem);
    const nodes = [];
    let best = start, bestNode = null;

    function relax(fixed) {
        let room = capacity, total = 0;
        for (const i of order) {
            if (fixed[i] === 1) {
                room -= weights[i];
                total += values[i];
            }
        }
        if (room < 0) return { bound: -Infinity, item: null };
        const free = order.filter(i => fixed[i] === undefined);
        for (let f = 0; f < free.length && room > 0; f++) {
            const i = free[f];
            if (weights[i] <= room) {
                room -= weights[i];
                total += values[i];
                continue;
            }
            const fill = j => Math.floor(room * values[j] / weights[j] + EPS);
            if (!tight) return { bound: total + fill(i), item: i };
            // Item i stays out, or it goes in and pushes out part of a better item.
            const without = total + (f + 1 < free.length ? fill(free[f + 1]) : 0);
            const p = free[f - 1];
            const within = f === 0 ? -Infinity
                : total + Math.floor(values[i] - (weights[i] - room) * values[p] / weights[p] + EPS);
            return { bound: Math.max(without, within), item: i };
        }
        return { bound: total, item: null };
    }

    (function visit(fixed, parent, depth) {
        const node = { parent, depth, kids: [], best, ...relax(fixed) };
        const id = nodes.push(node) - 1;
        if (parent !== null) nodes[parent].kids.push(id);
        if (node.bound === -Infinity) {
            node.state = 'infeasible';
        } else if (node.bound <= best) {
            node.state = 'pruned';
        } else if (node.item === null) {
            node.state = 'solution';
            best = node.bound;
            bestNode = id;
        } else {
            node.state = 'branched';
            for (const value of [1, 0]) visit({ ...fixed, [node.item]: value }, id, depth + 1);
        }
    })({}, null, 0);

    return { nodes, best, bestNode };
}

/* ---------------------------------------- 2. Cutting planes for a 2-D integer program */

export const excess = ([a, b, c], [x, y]) => a * x + b * y - c;
const gcd = (a, b) => (b ? gcd(b, a % b) : Math.abs(a));
export const isInteger = p => p.every(v => Math.abs(v - Math.round(v)) < 1e-5);

/** The part of a convex polygon where a*x + b*y <= c. */
export function clip(polygon, row) {
    const kept = [];
    polygon.forEach((p, i) => {
        const q = polygon[(i + 1) % polygon.length];
        const u = excess(row, p), v = excess(row, q);
        if (u <= EPS) kept.push(p);
        if ((u < -EPS && v > EPS) || (u > EPS && v < -EPS)) {
            const s = u / (u - v);
            kept.push([p[0] + s * (q[0] - p[0]), p[1] + s * (q[1] - p[1])]);
        }
    });
    return kept;
}

/** Edges of a counterclockwise polygon as rows [a, b, c] with a*x + b*y <= c inside. */
export const edgesOf = polygon => polygon.map((p, i) => {
    const q = polygon[(i + 1) % polygon.length];
    const a = q[1] - p[1], b = p[0] - q[0];
    return [a, b, a * p[0] + b * p[1]];
});

/** Counterclockwise convex hull. */
export function hull(points) {
    const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const half = list => {
        const chain = [];
        for (const p of list) {
            while (chain.length > 1) {
                const [o, q] = chain.slice(-2);
                if ((q[0] - o[0]) * (p[1] - o[1]) - (q[1] - o[1]) * (p[0] - o[0]) > 0) break;
                chain.pop();
            }
            chain.push(p);
        }
        return chain.slice(0, -1);
    };
    return [...half(sorted), ...half(sorted.reverse())];
}

/** Integer points inside a convex polygon. */
export function integerPoints(polygon) {
    const rows = edgesOf(polygon), points = [];
    const [xs, ys] = [0, 1].map(k => polygon.map(p => p[k]));
    for (let x = Math.ceil(Math.min(...xs)); x <= Math.max(...xs); x++) {
        for (let y = Math.ceil(Math.min(...ys)); y <= Math.max(...ys); y++) {
            if (rows.every(row => excess(row, [x, y]) <= EPS)) points.push([x, y]);
        }
    }
    return points;
}

/**
 * The intersection cut from a vertex and the split `floor(d) <= direction*x <= floor(d) + 1`,
 * as in Gomory's mixed-integer cuts: no integer point lies strictly between the two lines, so
 * the corner can go up to where its two edges leave the strip. Returned as a row [a, b, c].
 */
function splitCut(vertex, neighbors, [a, b]) {
    const level = a * vertex[0] + b * vertex[1], part = level - Math.floor(level);
    if (part < 0.03 || part > 0.97) return null;
    const exits = neighbors.map(q => {
        const ray = [q[0] - vertex[0], q[1] - vertex[1]], speed = a * ray[0] + b * ray[1];
        if (Math.abs(speed) < 1e-7) return { ray, far: true };
        const reach = speed > 0 ? (1 - part) / speed : -part / speed;
        return { ray, point: [vertex[0] + reach * ray[0], vertex[1] + reach * ray[1]] };
    });
    const [p, q] = exits;
    if (p.far && q.far) return null;
    const through = p.far ? q.point : p.point;
    const along = p.far ? p.ray : q.far ? q.ray : [q.point[0] - p.point[0], q.point[1] - p.point[1]];
    const size = Math.hypot(...along);
    if (size < 1e-7) return null;
    const row = [along[1] / size, -along[0] / size];
    row.push(row[0] * through[0] + row[1] * through[1]);
    return excess(row, vertex) > 0 ? row : row.map(v => -v);
}

const splits = [];
for (let a = 0; a <= 4; a++) {
    for (let b = -4; b <= 4; b++) if (gcd(a, b) === 1 && (a || b > 0)) splits.push([a, b]);
}

/**
 * What a cut a * x <= b at a corner looks like, as five numbers: how deep it goes, how well it is
 * aligned with the objective, how far it reaches along the two edges at the corner (at most 4,
 * the shorter one first), and the area of the corner between them.
 */
function lookOf(cut, peak, neighbors, cost) {
    const depth = excess(cut, peak), rays = neighbors.map(p => [0, 1].map(i => (p[i] - peak[i]) / (distance(p, peak) || 1)));
    const reach = rays.map(ray => { // the excess falls by `drop` per unit along the edge
        const drop = -(cut[0] * ray[0] + cut[1] * ray[1]);
        return drop > depth / 4 ? depth / drop : 4;
    });
    const area = reach[0] * reach[1] * Math.abs(rays[0][0] * rays[1][1] - rays[0][1] * rays[1][0]) / 2;
    return [depth, (cut[0] * cost[0] + cut[1] * cost[1]) / Math.hypot(...cost), Math.min(...reach), Math.max(...reach), Math.min(4, area)];
}

/**
 * Maximize `cost` over the integer points of a polygon with general-purpose cuts. Each round
 * draws `pool` splits at random, and `choose(looks, offers)` picks one of the cuts they give from
 * what they look like (see `lookOf`); without it, the deepest. Such cuts are valid but rarely
 * facets of the integer hull, so it takes many of them to reach an integer optimum.
 */
export function cutRepeatedly(polygon, cost, { pool = 4, rounds = 40, random = Math.random, choose = null, distinct = false } = {}) {
    const value = p => cost[0] * p[0] + cost[1] * p[1];
    const points = integerPoints(polygon), steps = [];
    let shape = polygon;
    for (;;) {
        const i = shape.reduce((top, p, k) => (value(p) > value(shape[top]) + EPS ? k : top), 0);
        const peak = shape[i];
        if (isInteger(peak)) return { points, steps, best: peak.map(Math.round) };
        if (steps.length === rounds) return { points, steps, best: null };
        const neighbors = [shape.at(i - 1), shape[(i + 1) % shape.length]];
        const offers = [];
        for (let tries = 0; offers.length < pool && tries < 60; tries++) {
            const cut = splitCut(peak, neighbors, splits[Math.floor(random() * splits.length)]);
            if (!cut || excess(cut, peak) <= 1e-4) continue;
            // Different splits can give the same line. The figure needs one line per score bar.
            if (distinct && offers.some(row => row.every((v, k) => Math.abs(v - cut[k]) < 1e-7))) continue;
            offers.push(cut);
        }
        if (!offers.length) return { points, steps, best: null };
        const looks = offers.map(row => lookOf(row, peak, neighbors, cost));
        const chosen = choose ? choose(looks, offers, { shape, peak }) : looks.reduce((top, look, k) => (look[0] > looks[top][0] ? k : top), 0);
        const cut = offers[chosen];
        const left = clip(shape, cut).filter((p, k, all) => distance(p, all.at(k - 1)) > 1e-6);
        steps.push({ peak, cut, offers, looks, chosen, before: shape, shape: left });
        shape = left;
    }
}

/* ---------------------------------------- 3. Block structure in a constraint matrix */

/** Groups of rows that share columns, ignoring the rows in `relaxed`. Largest group first. */
export function blocksOf(matrix, relaxed) {
    const columns = matrix[0].length, leader = [...Array(columns).keys()];
    const find = v => (leader[v] === v ? v : (leader[v] = find(leader[v])));
    const used = matrix.map(row => row.flatMap((v, j) => (v ? [j] : [])));
    used.forEach((list, i) => { if (!relaxed.includes(i)) list.forEach(j => { leader[find(j)] = find(list[0]); }); });
    const groups = new Map();
    for (let j = 0; j < columns; j++) {
        const g = find(j);
        if (!groups.has(g)) groups.set(g, { rows: [], columns: [] });
        groups.get(g).columns.push(j);
    }
    used.forEach((list, i) => { if (!relaxed.includes(i)) groups.get(find(list[0])).rows.push(i); });
    return [...groups.values()].sort((a, b) => b.columns.length - a.columns.length || a.columns[0] - b.columns[0]);
}

/**
 * Looks for a few rows whose relaxation makes a matrix fall apart into blocks. Each step
 * relaxes the row that leaves the smallest blocks; among equals, the row with most entries.
 * Stops when no block holds more than the fraction `share` of the columns.
 */
export function findBlocks(matrix, share = 0.4) {
    const size = matrix.map(row => row.reduce((sum, v) => sum + (v ? 1 : 0), 0));
    const work = relaxed => blocksOf(matrix, relaxed).reduce((sum, block) => sum + block.columns.length ** 2, 0);
    const steps = [{ relaxed: [], blocks: blocksOf(matrix, []) }];
    while (steps.at(-1).blocks[0].columns.length > share * matrix[0].length) {
        const { relaxed } = steps.at(-1);
        const next = matrix.map((_, i) => i).filter(i => !relaxed.includes(i))
            .map(i => ({ i, work: work([...relaxed, i]) }))
            .reduce((a, b) => (b.work < a.work || (b.work === a.work && size[b.i] > size[a.i]) ? b : a)).i;
        steps.push({ relaxed: [...relaxed, next], blocks: blocksOf(matrix, [...relaxed, next]) });
    }
    return steps;
}

/**
 * Permutes columns and rows in turn until the blocks of `findBlocks` lie along the diagonal. In
 * each round every column moves to the average position of its entries, and then every row does
 * (the barycenter rule of graph drawing). Returns the order of rows and columns at the start and
 * after every permutation, and at the end with the relaxed rows at the bottom. Returns null if
 * some block is still in pieces after `most` rounds.
 */
export function permuteIntoBlocks(matrix, { blocks, relaxed }, most = 12) {
    const place = order => order.reduce((at, v, k) => { at[v] = k; return at; }, []);
    const sorted = (order, entries, other) => {
        const at = place(other), now = place(order);
        const mean = order.map((_, v) => { const list = entries(v); return list.length ? list.reduce((sum, u) => sum + at[u], 0) / list.length : now[v]; });
        return [...order].sort((a, b) => mean[a] - mean[b] || now[a] - now[b]);
    };
    const inRow = i => matrix[i].flatMap((v, j) => (v ? [j] : [])), inColumn = j => matrix.flatMap((row, i) => (row[j] ? [i] : []));
    const blockOf = key => blocks.reduce((map, block, b) => { block[key].forEach(v => map.set(v, b)); return map; }, new Map());
    const ofRow = blockOf('rows'), ofColumn = blockOf('columns');
    const pieces = (order, map) => order.filter(v => map.has(v)).map(v => map.get(v)).filter((b, k, all) => b !== all[k - 1]);
    const steps = [{ rows: matrix.map((_, i) => i), columns: matrix[0].map((_, j) => j) }];
    for (let round = 0; round < most; round++) {
        const { rows } = steps.at(-1), columns = sorted(steps.at(-1).columns, inColumn, rows), next = sorted(rows, inRow, columns);
        steps.push({ rows, columns }, { rows: next, columns });
        const [across, down] = [pieces(columns, ofColumn), pieces(next, ofRow)];
        if (across.length === blocks.length && down.join() === across.join()) {
            steps.push({ rows: [...next.filter(i => !relaxed.includes(i)), ...next.filter(i => relaxed.includes(i))], columns });
            return { steps, order: across };
        }
    }
    return null;
}

/**
 * Maximize values*x subject to rows*x <= limits with x binary and no negative data, by
 * depth-first search. The bound is the smallest fractional knapsack value of a single row.
 */
export function searchBlock({ values, rows, limits }) {
    const nodes = [];
    let best = 0, bestNode = 0;
    function bound(fixed) {
        let least = { bound: Infinity, item: null };
        rows.forEach((row, r) => {
            let room = limits[r], total = 0, item = null;
            const free = [];
            values.forEach((v, j) => {
                if (fixed[j] === 1) { room -= row[j]; total += v; } else if (fixed[j] === undefined) free.push(j);
            });
            if (room < 0) least = { bound: -Infinity, item: null };
            free.sort((i, j) => values[j] * row[i] - values[i] * row[j]);
            for (const j of free) {
                if (row[j] <= room) { room -= row[j]; total += values[j]; continue; }
                total += values[j] * room / row[j];
                item = j;
                break;
            }
            if (total < least.bound) least = { bound: total, item };
        });
        return least;
    }
    (function visit(fixed, parent, depth) {
        const node = { parent, depth, kids: [], ...bound(fixed) };
        const id = nodes.push(node) - 1;
        if (parent !== null) nodes[parent].kids.push(id);
        if (Math.floor(node.bound + EPS) <= best) return;
        const item = node.item ?? values.findIndex((_, j) => fixed[j] === undefined);
        const taken = values.map((_, j) => fixed[j] ?? 1);
        const fits = rows.every((row, r) => row.reduce((sum, w, j) => sum + w * taken[j], 0) <= limits[r]);
        if (fits) { // everything still open goes in
            best = taken.reduce((sum, t, j) => sum + t * values[j], 0);
            bestNode = id;
            return;
        }
        for (const value of [1, 0]) visit({ ...fixed, [item]: value }, id, depth + 1);
    })({}, null, 0);
    return { nodes, best, bestNode };
}

/* ---------------------------------------- 4. QAOA for maximum cut */

export const cutSize = (edges, state) =>
    edges.filter(([i, j]) => (state >> i & 1) !== (state >> j & 1)).length;

/** The number of edges cut by every basis state. */
export const allCuts = (edges, qubits) => Array.from({ length: 1 << qubits }, (_, state) => cutSize(edges, state));

/**
 * Exact simulation of QAOA. `sizes` comes from allCuts; every layer [gamma, beta] first turns
 * the phase of each state by its cut size, then rotates all qubits. Returns the probability of
 * measuring each state. Layers with smaller angles show a circuit that is still running.
 */
export function qaoa(sizes, layers) {
    const size = sizes.length, re = new Float64Array(size).fill(1 / Math.sqrt(size)), im = new Float64Array(size);
    for (const [gamma, beta] of layers) {
        for (let s = 0; s < size; s++) {
            const c = Math.cos(gamma * sizes[s]), d = Math.sin(gamma * sizes[s]), a = re[s], b = im[s];
            [re[s], im[s]] = [a * c + b * d, b * c - a * d];
        }
        const c = Math.cos(beta), d = Math.sin(beta);
        for (let bit = 1; bit < size; bit <<= 1) { // the mixer: cos(beta) I - i sin(beta) X on every qubit
            for (let s = 0; s < size; s++) {
                if (s & bit) continue;
                const t = s | bit, [a, b, e, f] = [re[s], im[s], re[t], im[t]];
                re[s] = c * a + d * f;
                im[s] = c * b - d * e;
                re[t] = c * e + d * b;
                im[t] = c * f - d * a;
            }
        }
    }
    return re.map((v, s) => v * v + im[s] * im[s]);
}

export const expectedCut = (sizes, chances) => chances.reduce((sum, p, s) => sum + p * sizes[s], 0);

/** Good angles for 1, 2, ..., `depth` layers: a grid for the first, then local search from stretched angles. */
export function tuneQaoa(sizes, depth, grid = 16) {
    const value = layers => expectedCut(sizes, qaoa(sizes, layers)), found = [];
    let best = null, top = -1;
    for (let g = 1; g < grid; g++) {
        for (let b = 1; b < grid; b++) {
            const trial = [[Math.PI * g / grid, Math.PI / 2 * b / grid]], v = value(trial);
            if (v > top) [best, top] = [trial, v];
        }
    }
    for (let p = 1; p <= depth; p++) {
        if (p > 1) { // the angles of p - 1 layers, read off at p places
            const at = i => best[Math.min(Math.max(i, 0), p - 2)];
            best = Array.from({ length: p }, (_, i) => [0, 1].map(k => (i * at(i - 1)[k] + (p - 1 - i) * at(i)[k]) / (p - 1)));
            top = value(best);
        }
        for (let step = 0.15; step > 0.004;) {
            let moved = false;
            for (let i = 0; i < 2 * p; i++) {
                for (const way of [step, -step]) {
                    const trial = best.map((layer, l) => layer.map((angle, k) => (2 * l + k === i ? angle + way : angle))), v = value(trial);
                    if (v > top + 1e-9) { [best, top, moved] = [trial, v, true]; break; }
                }
            }
            if (!moved) step /= 2;
        }
        found.push(best);
    }
    return found;
}

/* ---------------------------------------- 5. Shortest paths on a road map */

/** Unpacks a map from sector-maps.js. */
export function roadNetwork({ junctions, roads }) {
    const pairs = list => Array.from({ length: list.length / 2 }, (_, i) => [list[2 * i] / 10, list[2 * i + 1] / 10]);
    const places = pairs(junctions), links = places.map(() => []);
    const stretches = roads.map(([a, b, ...bends]) => {
        const path = [places[a], ...pairs(bends), places[b]];
        const length = path.slice(1).reduce((sum, p, i) => sum + distance(path[i], p), 0);
        links[a].push({ to: b, length, path });
        links[b].push({ to: a, length, path: [...path].reverse() });
        return path;
    });
    return { places, links, stretches };
}

/** Dijkstra's algorithm. Returns the lengths of the shortest paths and a way to trace them. */
export function shortestPaths({ places, links }, from) {
    const length = places.map(() => Infinity), via = [], queue = [[0, from]];
    length[from] = 0;
    while (queue.length) {
        let k = 0;
        for (let i = 1; i < queue.length; i++) if (queue[i][0] < queue[k][0]) k = i;
        const [[so, v]] = queue.splice(k, 1);
        if (so > length[v]) continue;
        for (const link of links[v]) {
            const total = so + link.length;
            if (total < length[link.to] - EPS) {
                length[link.to] = total;
                via[link.to] = { from: v, path: link.path };
                queue.push([total, link.to]);
            }
        }
    }
    const trace = to => {
        let path = [places[to]];
        for (let v = to; v !== from; v = via[v].from) path = [...via[v].path.slice(0, -1), ...path];
        return path;
    };
    return { length, trace };
}

/* ---------------------------------------- 6. Traveling salesman problem with a drone */

/** Length of the shortest tour for a truck alone (Held-Karp, exact). Stop 0 is the depot. */
export function shortestTour(D) {
    const n = D.length - 1, full = 1 << n;
    const cost = new Float64Array(full * n).fill(Infinity);
    for (let i = 0; i < n; i++) cost[(1 << i) * n + i] = D[0][i + 1];
    for (let set = 1; set < full; set++) {
        for (let i = 0; i < n; i++) {
            const here = cost[set * n + i];
            if (here === Infinity) continue;
            for (let j = 0; j < n; j++) {
                if (set >> j & 1) continue;
                const at = (set | 1 << j) * n + j, value = here + D[i + 1][j + 1];
                if (value < cost[at]) cost[at] = value;
            }
        }
    }
    let best = Infinity;
    for (let i = 0; i < n; i++) best = Math.min(best, cost[(full - 1) * n + i] + D[i + 1][0]);
    return best;
}

/**
 * Best way to share a fixed visiting order between truck and drone (dynamic program of
 * Agatz et al.). One leg runs from stop i to stop j; the drone may serve one stop k in between.
 */
function share(order, road, air) {
    const tour = [0, ...order, 0], last = tour.length - 1;
    const along = [0];
    for (let s = 1; s <= last; s++) along.push(along[s - 1] + road[tour[s - 1]][tour[s]]);
    const finish = new Array(last + 1).fill(Infinity), from = [], flown = [];
    finish[0] = 0;
    for (let j = 1; j <= last; j++) {
        const drive = finish[j - 1] + along[j] - along[j - 1];
        if (drive < finish[j]) [finish[j], from[j], flown[j]] = [drive, j - 1, 0];
        for (let i = 0; i < j - 1; i++) {
            for (let k = i + 1; k < j; k++) {
                const a = tour[k - 1], c = tour[k], b = tour[k + 1];
                const truck = along[j] - along[i] - road[a][c] - road[c][b] + road[a][b];
                const time = finish[i] + Math.max(truck, air[tour[i]][c] + air[c][tour[j]]);
                if (time < finish[j] - EPS) [finish[j], from[j], flown[j]] = [time, i, k];
            }
        }
    }
    return { time: finish[last], tour, from, flown };
}

/** Local search over visiting orders: reverse a stretch, swap two stops, move one stop. */
function improve(order, road, air) {
    let current = share(order, road, air);
    for (let improved = true; improved;) {
        improved = false;
        for (let i = 0; i < order.length; i++) {
            for (let j = i + 1; j < order.length; j++) {
                const [head, body, tail] = [order.slice(0, i), order.slice(i, j + 1), order.slice(j + 1)];
                const trials = [
                    [...body].reverse(),
                    [body.at(-1), ...body.slice(1, -1), body[0]],
                    [...body.slice(1), body[0]],
                    [body.at(-1), ...body.slice(0, -1)]
                ];
                for (const middle of trials) {
                    const trial = [...head, ...middle, ...tail];
                    const result = share(trial, road, air);
                    if (result.time < current.time - 1e-6) {
                        [order, current, improved] = [trial, result, true];
                        break;
                    }
                }
            }
        }
    }
    return current;
}

export function shuffled(list, random) {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

/**
 * Plan truck and drone routes heuristically from travel times by road and by air.
 * Returns the legs in time order: { start, end, stops, customer }, where `stops` is the
 * truck's path and `customer` is served by the drone (null if it stays on the truck).
 */
export function planTruckAndDrone(road, air, { restarts = 8, random = Math.random } = {}) {
    const customers = road.slice(1).map((_, i) => i + 1);
    let plan = { time: Infinity };
    for (let r = 0; r < restarts; r++) {
        const trial = improve(shuffled(customers, random), road, air);
        if (trial.time < plan.time - 1e-6) plan = trial;
    }
    const legs = [];
    for (let j = plan.tour.length - 1; j > 0; j = plan.from[j]) {
        const i = plan.from[j], k = plan.flown[j];
        const stops = plan.tour.slice(i, j + 1).filter((_, s) => k === 0 || i + s !== k);
        const customer = k ? plan.tour[k] : null;
        const truck = stops.slice(1).reduce((sum, stop, s) => sum + road[stops[s]][stop], 0);
        const drone = k ? air[stops[0]][customer] + air[customer][stops.at(-1)] : 0;
        legs.unshift({ stops, customer, length: Math.max(truck, drone) });
    }
    let clock = 0;
    for (const leg of legs) {
        leg.start = clock;
        leg.end = clock += leg.length;
    }
    return { legs, time: plan.time };
}

/* ---------------------------------------- 7. Wildfire patrol */

/** The cells whose centers lie within half a cell of the straight line from p to q. */
export function seenBetween(cells, p, q) {
    const length = distance(p, q) || 1;
    return cells.flatMap((cell, i) => {
        const t = ((cell[0] - p[0]) * (q[0] - p[0]) + (cell[1] - p[1]) * (q[1] - p[1])) / length ** 2;
        const s = Math.min(1, Math.max(0, t));
        return distance(cell, [p[0] + s * (q[0] - p[0]), p[1] + s * (q[1] - p[1])]) <= 0.5 + EPS ? [i] : [];
    });
}

/**
 * Routes for a few drones that leave from and return to a depot, each within its range, and
 * see as much risk as possible (a team orienteering problem). Cheapest insertion by risk
 * gained per distance, then rounds that drop part of the plan and fill it up again.
 * Returns the visited cells of each drone, from depot to depot.
 */
export function planPatrol(cells, risk, depot, { drones = 2, range = 14, rounds = 12, random = Math.random } = {}) {
    const n = cells.length, views = [];
    const view = (i, j) => (views[i * n + j] ??= seenBetween(cells, cells[i], cells[j]));
    const loop = stops => [depot, ...stops, depot];
    const length = stops => loop(stops).reduce((sum, i, k, all) => (k ? sum + distance(cells[all[k - 1]], cells[i]) : 0), 0);
    const look = (stops, seen = new Uint8Array(n)) => {
        loop(stops).forEach((i, k, all) => { if (k) for (const c of view(all[k - 1], i)) seen[c] = 1; });
        return seen;
    };
    const total = seen => seen.reduce((sum, yes, i) => sum + yes * risk[i], 0);
    const score = plan => total(plan.reduce((seen, stops) => look(stops, seen), new Uint8Array(n)));
    const risky = cells.map((_, i) => i).filter(i => i !== depot && risk[i] > 0);

    const fill = plan => {
        for (;;) {
            let best = { rate: 1e-9 };
            plan.forEach((stops, d) => {
                const others = plan.filter((_, e) => e !== d).reduce((seen, s) => look(s, seen), new Uint8Array(n));
                const now = total(look(stops, others.slice())), used = length(stops);
                for (const i of risky) {
                    if (stops.includes(i)) continue;
                    for (let k = 0; k <= stops.length; k++) {
                        const trial = [...stops.slice(0, k), i, ...stops.slice(k)], longer = length(trial);
                        if (longer > range) continue;
                        const rate = (total(look(trial, others.slice())) - now) / (longer - used + 0.2);
                        if (rate > best.rate) best = { rate, d, trial };
                    }
                }
            });
            if (!best.trial) return plan;
            plan = plan.map((stops, d) => (d === best.d ? best.trial : stops));
        }
    };
    let best = fill(Array.from({ length: drones }, () => [])), top = score(best);
    for (let r = 0; r < rounds; r++) {
        const trial = fill(best.map(stops => stops.filter(() => random() > 0.4))), value = score(trial);
        if (value > top) [best, top] = [trial, value];
    }
    return { routes: best.map(loop), seen: top };
}

/* ---------------------------------------- 8. Payments that change a vendor's route */

/**
 * Shortest tours from stop 0 through every set of the other stops (Held-Karp). Bit i of a set
 * stands for stop i + 1. Returns the lengths and a function that lists a tour.
 */
export function everyTour(D) {
    const n = D.length - 1, full = 1 << n;
    const cost = new Float64Array(full * n).fill(Infinity), from = new Int8Array(full * n).fill(-1);
    const length = new Float64Array(full).fill(Infinity), last = new Int8Array(full);
    length[0] = 0;
    for (let i = 0; i < n; i++) cost[(1 << i) * n + i] = D[0][i + 1];
    for (let set = 1; set < full; set++) {
        for (let i = 0; i < n; i++) {
            const here = cost[set * n + i];
            if (here === Infinity) continue;
            if (here + D[i + 1][0] < length[set]) [length[set], last[set]] = [here + D[i + 1][0], i];
            for (let j = 0; j < n; j++) {
                if (set >> j & 1) continue;
                const at = (set | 1 << j) * n + j, value = here + D[i + 1][j + 1];
                if (value < cost[at]) [cost[at], from[at]] = [value, i];
            }
        }
    }
    const tour = set => {
        const stops = [0];
        for (let i = last[set], left = set; left;) {
            stops.push(i + 1);
            const before = from[left * n + i];
            [left, i] = [left & ~(1 << i), before];
        }
        return [...stops, 0].reverse();
    };
    return { length, tour };
}

/**
 * The least total payment that makes `target` a most profitable set of stops for a vendor who
 * earns profit[set] without payments. A rival set forgoes the payments at the stops it skips,
 * so for every set S of skipped stops, payments(S) >= best profit that skips S - profit[target].
 * This linear program is solved through its dual with the simplex method. Returns null when no
 * payment within the budget works, for example because an extra stop would pay for itself.
 */
export function leastPayments(profit, target, budget) {
    const need = new Float64Array(profit.length).fill(-Infinity);
    for (let rival = 0; rival < profit.length; rival++) {
        const skipped = target & ~rival, gain = profit[rival] - profit[target];
        if (gain > need[skipped]) need[skipped] = gain;
    }
    if (need[0] > EPS || need.some(v => v > budget + EPS)) return null;
    const stops = [];
    for (let i = 0; 1 << i <= target; i++) if (target >> i & 1) stops.push(i);
    const sets = [];
    for (let S = target; S; S = (S - 1) & target) if (need[S] > EPS) sets.push(S);
    // Rows: stops. Columns: skipped sets, then slacks, then the right-hand side.
    const rows = stops.map((i, r) => [...sets.map(S => S >> i & 1), ...stops.map((_, q) => (q === r ? 1 : 0)), 1]);
    const top = [...sets.map(S => need[S]), ...stops.map(() => 0), 0], basis = stops.map((_, r) => sets.length + r);
    for (;;) {
        const column = top.findIndex((v, j) => j < top.length - 1 && v > EPS); // Bland's rule
        if (column < 0) break;
        let pivot = -1;
        rows.forEach((row, r) => {
            if (row[column] < EPS) return;
            const ratio = row.at(-1) / row[column], best = pivot < 0 ? Infinity : rows[pivot].at(-1) / rows[pivot][column];
            if (ratio < best - EPS || (ratio < best + EPS && basis[r] < basis[pivot])) pivot = r;
        });
        basis[pivot] = column;
        const scale = rows[pivot][column];
        rows[pivot] = rows[pivot].map(v => v / scale);
        for (const row of [...rows, top]) {
            if (row === rows[pivot] || !row[column]) continue;
            const factor = row[column];
            rows[pivot].forEach((v, j) => { row[j] -= factor * v; });
        }
    }
    const pay = stops.map((_, r) => Math.max(0, -top[sets.length + r])), total = pay.reduce((a, b) => a + b, 0);
    return total > budget + 1e-6 ? null : { total, pay: new Map(stops.map((i, r) => [i, pay[r]])) };
}

/**
 * Payments of a government to a mobile food vendor over several days (a bilevel problem).
 *   D          road distances between the depot (0) and the stops
 *   revenue    what the vendor earns at each stop; `perDistance` is the cost of driving
 *   limit      longest tour in a day
 *   access     how easily the community at each stop can buy food today, without the vendor
 *   keep       a visit adds 1 to the access of a community; this share is left a day later
 * Each day the vendor maximizes profit, taking the proposed tour if tied. Anticipating this,
 * the government maximizes the Nash social welfare (the product over all communities) of the
 * access collected over the days, one day after the other. Each day is solved exactly: sets of
 * stops in order of welfare, until the remaining budget can pay for one.
 */
export function planPayments({ D, revenue, perDistance, limit, access, keep, days, budget }) {
    const { length, tour } = everyTour(D), count = revenue.length;
    const profit = length.map((far, set) => {
        if (far > limit) return -Infinity;
        let total = -perDistance * far;
        for (let i = 0; i < count; i++) if (set >> i & 1) total += revenue[i];
        return total;
    });
    const alone = profit.reduce((best, v, set) => (v > profit[best] ? set : best), 0), most = profit[alone];
    const collected = access.map(v => days * v), plan = [];
    let left = budget;
    for (let day = 0; day < days; day++) {
        let worth = 0; // of a visit today until the last day
        for (let t = day; t < days; t++) worth += keep ** (t - day);
        const gain = collected.map(v => Math.log(1 + worth / v)), today = left / (days - day), choices = [];
        // Whatever it skips, the vendor must be paid at least the profit it gives up.
        profit.forEach((v, set) => {
            if (v < most - today - EPS) return;
            let score = 0;
            for (let i = 0; i < count; i++) if (set >> i & 1) score += gain[i];
            choices.push({ set, score });
        });
        choices.sort((a, b) => b.score - a.score);
        for (const { set } of choices) {
            const payments = leastPayments(profit, set, today);
            if (!payments) continue;
            plan.push({ set, tour: tour(set), length: length[set], ...payments });
            left -= payments.total;
            for (let i = 0; i < count; i++) if (set >> i & 1) collected[i] += worth;
            break;
        }
    }
    return { alone: { set: alone, tour: tour(alone), length: length[alone] }, days: plan, spent: budget - left, collected, profit };
}

/* ---------------------------------------- 9. A factory: layout, schedule and robots */

/**
 * The factory floor. Robots drive on aisles (.) and stop in docks: machine slots have a dock in
 * one corner (0 to 5), raw material waits in two docks (s, t), and every robot has a place of
 * its own (a to d). Everything else (#) is closed.
 */
const FLOOR = [
    '#.......',
    'a.##.##.',
    'b.0#.1#.',
    '#.......',
    's.##.##.',
    't.2#.3#.',
    '#.......',
    'c.##.##.',
    'd.4#.5#.',
    '#.......'
];

export const floor = (() => {
    const columns = FLOOR[0].length, text = FLOOR.join(''), cells = [...Array(text.length).keys()];
    const find = marks => [...marks].map(mark => text.indexOf(mark));
    const beside = cells.map(v => [v - columns, v + columns, v % columns ? v - 1 : -1, (v + 1) % columns ? v + 1 : -1]
        .filter(u => text[u] && text[u] !== '#'));
    const aisle = cells.map(v => text[v] === '.');
    /** Steps from one cell to all others, through aisles only. */
    const steps = from => {
        const far = cells.map(() => Infinity), queue = [from];
        far[from] = 0;
        for (const v of queue) {
            if (v !== from && !aisle[v]) continue;
            for (const u of beside[v]) {
                if (far[u] < Infinity) continue;
                far[u] = far[v] + 1;
                queue.push(u);
            }
        }
        return far;
    };
    return { columns, rows: FLOOR.length, slots: find('012345'), stock: find('st'), homes: find('abcd'), aisle, beside, far: cells.map(steps) };
})();

/** Where each job goes, dock by dock, when machine m stands in slot layout[m]. */
const stations = (jobs, layout) => jobs.map((job, j) => [floor.stock[j % 2], ...job.map(({ machine }) => floor.slots[layout[machine]])]);

/** Sum of shortest loaded trips for comparing layouts, before routing around other robots. */
export const haul = (jobs, layout) => stations(jobs, layout)
    .reduce((sum, stops) => sum + stops.slice(1).reduce((s, stop, k) => s + floor.far[stops[k]][stop], 0), 0);

/** Improves a layout step by step: each time the best exchange of two slots, until none helps. */
export function improveLayout(jobs, layout) {
    const layouts = [layout];
    for (;;) {
        const now = layouts.at(-1);
        let best = now;
        for (let a = 0; a < floor.slots.length; a++) {
            for (let b = a + 1; b < floor.slots.length; b++) {
                const trial = now.map(slot => (slot === a ? b : slot === b ? a : slot));
                if (haul(jobs, trial) < haul(jobs, best)) best = trial;
            }
        }
        if (best === now) return layouts;
        layouts.push(best);
    }
}

/** Finishing time of a schedule that sends jobs in this order, if robots never met. */
function estimate(jobs, stops, order) {
    const at = [...floor.homes], free = at.map(() => 0), busy = [], ready = jobs.map(() => 0), next = jobs.map(() => 0);
    let last = 0;
    for (const j of order) {
        const k = next[j]++, { machine, time } = jobs[j][k], [from, to] = [stops[j][k], stops[j][k + 1]];
        let robot = 0, pick = Infinity;
        at.forEach((here, r) => {
            const arrive = Math.max(free[r] + floor.far[here][from], ready[j]);
            if (arrive < pick) [robot, pick] = [r, arrive];
        });
        [at[robot], free[robot]] = [to, pick + floor.far[from][to] + 2];
        ready[j] = busy[machine] = Math.max(free[robot], busy[machine] ?? 0) + time;
        last = Math.max(last, ready[j]);
    }
    return last;
}

/**
 * One robot fetches a load and brings it to its machine without meeting the others, whose
 * positions in every step are known. Breadth-first search over cells and time: each step the
 * robot moves one cell or waits; picking up and setting down take one step in the dock. Only
 * deliveries after which the robot can still get home count, so nobody ever gets stuck.
 */
function carry(others, { cell, time, home }, { from, to, ready }, horizon) {
    const size = floor.aisle.length;
    const clear = (t, u, v) => others.every(way => {
        const a = way[t], b = way[t + 1];
        if (b === v) return false;
        // Following another robot through a shared cell is safe only in a straight line.
        // A turn would bring their bodies within half a cell midway through the move.
        return (a !== v && b !== u) || b - a === v - u;
    });
    /** Expands all states reachable at each step; a state is a cell, plus `size` when loaded. */
    function search(start, begin, places, change, done) {
        const layers = [new Map([[start, null]])];
        for (let t = begin; t < horizon; t++) {
            const now = layers.at(-1), next = new Map();
            for (const state of now.keys()) {
                const loaded = state >= size ? size : 0, u = state - loaded;
                const result = done(t, state, () => {
                    const way = [];
                    for (let s = state, i = layers.length - 1; i >= 0; s = layers[i--].get(s)) way.unshift(s % size);
                    return way;
                });
                if (result) return result;
                for (const v of [...floor.beside[u], u]) {
                    if ((floor.aisle[v] || places.includes(v)) && !next.has(v + loaded) && clear(t, u, v)) next.set(v + loaded, state);
                }
                if (change(t, state) && clear(t, u, u)) next.set(u + size, state);
            }
            layers.push(next);
        }
        return null;
    }
    return search(cell, time, [cell, from, to], (t, state) => state === from && t >= ready, (t, state, trace) => {
        if (state !== to + size || !clear(t, to, to)) return null;
        const back = search(to, t + 1, [to, home], () => false, (_, s, way) => (s === home ? way() : null));
        return back && { way: [...trace(), ...back], delivered: t + 1 };
    });
}

/**
 * Schedules jobs on machines that are served by robots. The order of jobs comes from a random
 * local search on the estimate above; then every load gets the robot that delivers it first,
 * on a way free of collisions. jobs[j] lists { machine, time } in processing order.
 */
export function runFactory(jobs, layout, { tries = 150, random = Math.random, horizon = 240 } = {}) {
    const stops = stations(jobs, layout);
    let order = shuffled(jobs.flatMap((job, j) => job.map(() => j)), random), best = estimate(jobs, stops, order);
    for (let k = 0; k < tries; k++) {
        const trial = [...order], [a, b] = [0, 0].map(() => Math.floor(random() * order.length));
        trial.splice(b, 0, ...trial.splice(a, 1));
        const value = estimate(jobs, stops, trial);
        if (value <= best) [order, best] = [trial, value];
    }
    const robots = floor.homes.map(home => ({ home, cell: home, time: 0, way: Array(horizon + 1).fill(home), loads: [] }));
    const busy = [], ready = jobs.map(() => 0), next = jobs.map(() => 0), operations = [];
    for (const j of order) {
        const k = next[j]++, { machine, time } = jobs[j][k], task = { from: stops[j][k], to: stops[j][k + 1], ready: ready[j] };
        let chosen = null;
        for (const robot of robots) {
            const trip = carry(robots.filter(other => other !== robot).map(other => other.way), robot, task, horizon);
            if (trip && (!chosen || trip.delivered < chosen.trip.delivered)) chosen = { robot, trip };
        }
        if (!chosen) return null;
        const { robot, trip: { way, delivered } } = chosen;
        const picked = way.findIndex((cell, i) => cell === task.from && way[i + 1] === task.from && robot.time + i >= task.ready);
        way.forEach((cell, i) => { robot.way[robot.time + i] = cell; });
        robot.way.fill(robot.home, robot.time + way.length);
        robot.loads.push({ job: j, start: robot.time + picked + 1, end: delivered });
        [robot.cell, robot.time] = [task.to, delivered];
        const start = Math.max(delivered, busy[machine] ?? 0);
        ready[j] = busy[machine] = start + time;
        operations.push({ job: j, step: k, machine, delivered, start, end: start + time });
    }
    // Measure the routes actually taken with cargo, including detours but excluding waits.
    let loadedDistance = 0;
    for (const { way, loads } of robots) {
        for (const { start, end } of loads) {
            for (let t = start; t < end; t++) if (way[t] !== way[t + 1]) loadedDistance++;
        }
    }
    return { operations, robots, loadedDistance, finish: Math.max(...operations.map(({ end }) => end)) };
}

/* ---------------------------------------- 10. Lagrangian relaxations and their bounds */

/**
 * Generalized assignment: give every job to one machine at least cost. cost[m][j] and load[m][j]
 * belong to job j on machine m, which has room[m] for loads. The cost is Infinity, and the load 0,
 * when machine m cannot do job j. Depth-first branch and bound.
 */
export function bestAssignment({ cost, load, room }) {
    const jobs = cost[0].length, rest = Array(jobs + 1).fill(0), left = [...room];
    for (let j = jobs - 1; j >= 0; j--) rest[j] = rest[j + 1] + Math.min(...cost.map(row => row[j]));
    let best = Infinity;
    (function place(j, total) {
        if (total + rest[j] >= best) return;
        if (j === jobs) { best = total; return; }
        cost.forEach((row, m) => {
            if (load[m][j] > left[m]) return;
            left[m] -= load[m][j];
            place(j + 1, total + row[j]);
            left[m] += load[m][j];
        });
    })(0, 0);
    return best;
}

/**
 * Solves what is left of the problem at the given prices. Jobs in `jobs` may be done by any
 * number of machines, machines in `machines` have no limit. Branch and bound over the other
 * jobs; a knapsack table for every machine fills the remaining room with free jobs. Returns
 * the value, the machines chosen for each job, and the number of elementary steps it took.
 */
export function solveRelaxed({ load, room }, reduced, jobs, machines) {
    const limited = room.map((_, m) => !machines.includes(m)), kept = reduced[0].map((_, j) => j).filter(j => !jobs.includes(j));
    let work = 0;
    const tables = reduced.map((row, m) => {
        let table = Array(limited[m] ? room[m] + 1 : 1).fill({ value: 0, set: 0 });
        for (const j of jobs) {
            if (row[j] >= 0) continue;
            const need = limited[m] ? load[m][j] : 0;
            work += table.length;
            table = table.map((entry, r) => {
                const other = table[r - need];
                return other && other.value + row[j] < entry.value ? { value: other.value + row[j], set: other.set | 1 << j } : entry;
            });
        }
        return table;
    });
    const left = room.map((r, m) => (limited[m] ? r : 0)), at = [], rest = Array(kept.length + 1).fill(0);
    for (let k = kept.length - 1; k >= 0; k--) rest[k] = rest[k + 1] + Math.min(...reduced.map(row => row[kept[k]]));
    const byCost = kept.map(j => reduced.map((_, m) => m).filter(m => reduced[m][j] < Infinity).sort((a, b) => reduced[a][j] - reduced[b][j]));
    let best = { value: Infinity };
    (function place(k, total) {
        work += tables.length;
        // Filling the remaining room only gets harder, so this never exceeds what can be reached.
        const value = total + rest[k] + tables.reduce((sum, table, m) => sum + table[left[m]].value, 0);
        if (value >= best.value - 1e-9) return;
        if (k === kept.length) {
            best = { value, at: [...at], sets: tables.map((table, m) => table[left[m]].set) };
            return;
        }
        for (const m of byCost[k]) {
            const need = limited[m] ? load[m][kept[k]] : 0;
            if (need > left[m]) continue;
            left[m] -= need;
            at[k] = m;
            place(k + 1, total + reduced[m][kept[k]]);
            left[m] += need;
        }
    })(0, 0);
    const chosen = reduced[0].map((_, j) => (jobs.includes(j) ? best.sets.flatMap((set, m) => (set >> j & 1 ? [m] : [])) : [best.at[kept.indexOf(j)]]));
    return { value: best.value, chosen, work };
}

/**
 * Subgradient method for the Lagrangian relaxation that prices out some constraints: "one
 * machine per job" for the jobs in `jobs`, and the room of the machines in `machines`. The rest
 * is solved exactly, so every value is a valid lower bound. `target` is the value that the step
 * sizes aim at. Returns the best bound so far after every iteration, until `effort` is used up.
 */
export function relaxation(problem, { jobs, machines }, target, effort) {
    const { cost, load, room } = problem, rent = room.map(() => 0);
    const price = cost[0].map((_, j) => (jobs.includes(j) ? Math.min(...cost.map(row => row[j])) : 0));
    const scale = load.map(row => Math.max(...row) || 1), steps = []; // puts the room in units of one job
    let bound = -Infinity, used = 0, pace = 1, idle = 0;
    while (used < effort) {
        const reduced = cost.map((row, m) => row.map((c, j) => c - price[j] + rent[m] * load[m][j]));
        const { value, chosen, work } = solveRelaxed(problem, reduced, jobs, machines);
        const total = value + price.reduce((sum, v) => sum + v, 0) - rent.reduce((sum, v, m) => sum + v * room[m], 0);
        used += work;
        idle = total > bound + 1e-6 ? 0 : idle + 1;
        if (idle === 4) [pace, idle] = [pace / 2, 0];
        bound = Math.max(bound, total);
        steps.push({ used, bound });
        // Constraints that are violated get more expensive, slack ones cheaper.
        const missing = price.map((_, j) => (jobs.includes(j) ? 1 - chosen[j].length : 0));
        const over = room.map((r, m) => {
            const extra = chosen.reduce((sum, list, j) => sum + (list.includes(m) ? load[m][j] : 0), -r) / scale[m];
            return machines.includes(m) && (extra > 0 || rent[m] > 0) ? extra : 0; // a price of 0 cannot fall
        });
        const size = [...missing, ...over].reduce((sum, v) => sum + v * v, 0);
        if (!size) break; // nothing is violated: the bound is the optimum
        const step = pace * Math.max(target - total, 0.1) / size;
        missing.forEach((v, j) => { price[j] += step * v; });
        over.forEach((v, m) => { rent[m] = Math.max(0, rent[m] + step * v / scale[m]); });
    }
    return steps;
}

/**
 * Score of a relaxation between 0 and 1: the area under its bounds over the effort, scaled so
 * that `floor` counts as 0 and `target` as 1. An unfinished trial earns only its area so far,
 * measured against the same full budget as finished trials.
 */
export function boundScore(steps, floor, target, effort, elapsed = effort) {
    return steps.reduce((sum, { used, bound }, i) => {
        const until = Math.min(elapsed, effort, steps[i + 1]?.used ?? effort);
        return sum + Math.max(0, until - used) * Math.max(0, bound - floor);
    }, 0) / effort / (target - floor);
}

/* ---------------------------------------- 11. Vehicle routing: relaxation, capacity cuts, optimum */

/**
 * Dual simplex method for: minimize cost * x over x >= 0 and rows a * x <= b, with cost >= 0.
 * Rows can be added at any time; `solve` then continues from the last solution. The tableau
 * keeps one column per nonbasic variable. Variables are numbered: first x, then the slacks.
 */
export function linearProgram(cost) {
    const n = cost.length, outside = [...cost.keys()], basis = [], rows = [], reduced = [...cost];
    let value = 0;
    return {
        add(row, limit) {
            const line = outside.map(v => (v < n ? row[v] : 0));
            let right = limit;
            basis.forEach((v, i) => {
                if (v >= n || !row[v]) return;
                for (let j = 0; j < n; j++) line[j] -= row[v] * rows[i][j];
                right -= row[v] * rows[i][n];
            });
            basis.push(n + rows.length);
            rows.push([...line, right]);
        },
        solve() {
            for (let pivots = 0; pivots < 2000; pivots++) {
                let r = -1, c = -1, least = -1e-9, ratio = Infinity;
                rows.forEach((row, i) => { if (row[n] < least) [r, least] = [i, row[n]]; });
                if (r < 0) {
                    const x = Array(n).fill(0);
                    basis.forEach((v, i) => { if (v < n) x[v] = rows[i][n]; });
                    return { x, value };
                }
                const line = rows[r];
                for (let j = 0; j < n; j++) if (line[j] < -1e-9 && reduced[j] / -line[j] < ratio) [c, ratio] = [j, reduced[j] / -line[j]];
                if (c < 0) return null; // infeasible
                const pivot = line[c];
                for (let j = 0; j <= n; j++) line[j] /= pivot;
                line[c] = 1 / pivot;
                rows.forEach((row, i) => {
                    const factor = row[c];
                    if (i === r || !factor) return;
                    for (let j = 0; j <= n; j++) row[j] -= factor * line[j];
                    row[c] = -factor / pivot;
                });
                const factor = reduced[c];
                for (let j = 0; j < n; j++) reduced[j] -= factor * line[j];
                reduced[c] = -factor / pivot;
                value += factor * line[n];
                [basis[r], outside[c]] = [outside[c], basis[r]];
            }
            return null;
        }
    };
}

/** Pairs [i, j] with i < j of the places 0 (the depot) to n. */
export const pairs = n => Array.from({ length: n }, (_, i) => Array.from({ length: n - i }, (_, k) => [i, i + k + 1])).flat();

/**
 * Linear relaxation of the capacitated vehicle routing problem. Place 0 is the depot, customer i
 * needs demand[i], and every vehicle carries `capacity`. x[e] says how often pair e is driven.
 * `cut(set)` adds the rounded capacity inequality of a set of customers (bit i for customer
 * i + 1): at least ceil(demand / capacity) vehicles have to enter and leave it.
 */
export function routingRelaxation(D, demand, capacity) {
    const n = demand.length - 1, edges = pairs(n), program = linearProgram(edges.map(([i, j]) => D[i][j]));
    const within = set => edges.map(([i, j]) => (i && set >> (i - 1) & 1 && set >> (j - 1) & 1 ? 1 : 0));
    for (let i = 1; i <= n; i++) {
        const around = edges.map(edge => (edge.includes(i) ? 1 : 0));
        program.add(around, 2);
        program.add(around.map(v => -v), -2);
    }
    edges.forEach(([i], e) => { if (i) program.add(edges.map((_, k) => (k === e ? 1 : 0)), 1); });
    const size = set => set.toString(2).replaceAll('0', '').length;
    return {
        edges,
        solve: program.solve,
        // The inequality x(inside the set) <= customers - vehicles says the same with fewer terms.
        cut: set => program.add(within(set), size(set) - vehiclesFor(set, demand, capacity))
    };
}

export const vehiclesFor = (set, demand, capacity) =>
    Math.ceil(demand.reduce((sum, d, i) => sum + (i && set >> (i - 1) & 1 ? d : 0), 0) / capacity - 1e-9);

/** For every set of customers: how many vehicle trips are missing at its border (positive: a violated cut). */
export function violations(edges, x, demand, capacity) {
    const n = demand.length - 1, load = new Float64Array(1 << n), inner = new Float64Array(1 << n), count = new Uint8Array(1 << n);
    const link = demand.map(() => demand.map(() => 0));
    edges.forEach(([i, j], e) => { link[i][j] = link[j][i] = x[e]; });
    for (let set = 1; set < 1 << n; set++) {
        const i = 31 - Math.clz32(set), rest = set ^ 1 << i;
        load[set] = load[rest] + demand[i + 1];
        count[set] = count[rest] + 1;
        inner[set] = inner[rest];
        for (let j = 0; j < i; j++) if (rest >> j & 1) inner[set] += link[i + 1][j + 1];
    }
    return Float64Array.from(load, (v, set) => (set ? 2 * Math.ceil(v / capacity - 1e-9) - 2 * (count[set] - inner[set]) : 0));
}

/** The best routes, by dynamic programming over all sets of customers. */
export function bestRoutes(D, demand, capacity) {
    if (demand.some(d => d > capacity)) return { total: Infinity, routes: [] };
    const n = demand.length - 1, full = (1 << n) - 1, { length, tour } = everyTour(D), load = new Float64Array(1 << n);
    for (let set = 1; set <= full; set++) { const i = 31 - Math.clz32(set); load[set] = load[set ^ 1 << i] + demand[i + 1]; }
    const total = new Float64Array(1 << n).fill(Infinity), last = new Int32Array(1 << n);
    total[0] = 0;
    for (let set = 1; set <= full; set++) {
        const first = set & -set, others = set ^ first; // the route of the first customer, with any of the others
        for (let more = others; ; more = more - 1 & others) {
            const route = more | first;
            if (load[route] <= capacity && total[set ^ route] + length[route] < total[set]) [total[set], last[set]] = [total[set ^ route] + length[route], route];
            if (!more) break;
        }
    }
    const routes = [];
    for (let set = full; set; set ^= last[set]) routes.push(tour(last[set]));
    return { total: total[full], routes };
}

/* ---------------------------------------- 12. PDHG for a transportation problem */

/**
 * Primal-dual hybrid gradient with restarts for: minimize sum(cost * plan) over plan >= 0 with
 * row sums `supply` and column sums `demand`. Every step updates all entries at once. With
 * `restart` it continues from the average of its iterates whenever that is much closer to
 * optimal, and then balances the primal and dual step sizes (the rules of the solver PDLP); the
 * plan and error are those of the better of the last iterate and the average.
 * Every `every` steps it calls `see(steps, plan, error, restarted)`, until the error is below
 * `tolerance`. The error is the largest of the relative primal and dual residuals and the gap.
 */
export function transportByPdhg({ cost, supply, demand }, { restart = true, tolerance = 1e-4, most = 20000, every = 5 } = {}, see = () => {}) {
    const m = supply.length, n = demand.length, C = Float64Array.from(cost.flat()), pace = 0.95 / Math.sqrt(m + n);
    const norm = list => Math.sqrt(list.reduce((sum, v) => sum + v * v, 0)), scale = [1 + norm([...supply, ...demand]), 1 + norm(C)];
    const start = () => ({ x: new Float64Array(m * n), u: new Float64Array(m), v: new Float64Array(n) });
    const error = ({ x, u, v }) => {
        const rows = new Float64Array(m), columns = new Float64Array(n);
        let dual = 0, value = 0, bound = 0;
        for (let i = 0, k = 0; i < m; i++) {
            for (let j = 0; j < n; j++, k++) {
                rows[i] += x[k];
                columns[j] += x[k];
                value += C[k] * x[k];
                dual += Math.max(0, u[i] + v[j] - C[k]) ** 2;
            }
        }
        rows.forEach((r, i) => { bound += supply[i] * u[i]; rows[i] = r - supply[i]; });
        columns.forEach((c, j) => { bound += demand[j] * v[j]; columns[j] = c - demand[j]; });
        return Math.max(Math.sqrt(norm(rows) ** 2 + norm(columns) ** 2) / scale[0], Math.sqrt(dual) / scale[1], Math.abs(value - bound) / (1 + Math.abs(value) + Math.abs(bound)));
    };
    const copy = p => ({ x: p.x.slice(), u: p.u.slice(), v: p.v.slice() });
    let now = start(), from = copy(now), total = start(), count = 0, gap = Infinity;
    let weight = norm(C) / norm([...supply, ...demand]), reference = error(now), before = Infinity;
    for (let k = 1; k <= most && gap > tolerance; k++) {
        const { x, u, v } = now, rows = new Float64Array(m), columns = new Float64Array(n), tau = pace / weight, sigma = pace * weight;
        for (let i = 0, e = 0; i < m; i++) {
            for (let j = 0; j < n; j++, e++) {
                const next = Math.max(0, x[e] - tau * (C[e] - u[i] - v[j])), ahead = 2 * next - x[e];
                rows[i] += ahead;
                columns[j] += ahead;
                x[e] = next;
                total.x[e] += next;
            }
        }
        for (let i = 0; i < m; i++) total.u[i] += u[i] += sigma * (supply[i] - rows[i]);
        for (let j = 0; j < n; j++) total.v[j] += v[j] += sigma * (demand[j] - columns[j]);
        count++;
        if (k % every) continue;
        gap = error(now);
        let restarted = false, plan = now.x;
        if (restart) {
            const mean = { x: total.x.map(a => a / count), u: total.u.map(a => a / count), v: total.v.map(a => a / count) }, level = error(mean);
            if (level < gap) plan = mean.x;
            const least = Math.min(level, gap), stuck = least < 0.8 * reference && least > before;
            before = least;
            if (least < 0.2 * reference || stuck || count > 0.36 * k) {
                const next = level < gap ? mean : copy(now);
                const moved = norm(next.x.map((a, e) => a - from.x[e])), turned = norm([...next.u.map((a, i) => a - from.u[i]), ...next.v.map((a, j) => a - from.v[j])]);
                if (moved > 1e-12 && turned > 1e-12) weight = Math.exp(0.5 * Math.log(turned / moved) + 0.5 * Math.log(weight));
                [now, from, total, count, restarted, before] = [next, copy(next), start(), 0, true, Infinity];
                reference = least;
            }
            gap = least;
        }
        see(k, plan, gap, restarted);
    }
    return now;
}

/* ---------------------------------------- 13. Circuits from binary decision diagrams */

const half = (i, size) => { // the truth table of variable i alone
    let table = 0n;
    for (let s = 0; s < size; s++) if (s >> i & 1) table |= 1n << BigInt(s);
    return table;
};

/** Truth table, as a big integer, of a function of `count` variables given as bits => 0 or 1. */
export const truthTable = (f, count) => {
    let table = 0n;
    for (let s = 0; s < 1 << count; s++) if (f(Array.from({ length: count }, (_, i) => s >> i & 1))) table |= 1n << BigInt(s);
    return table;
};

/**
 * The reduced ordered binary decision diagram of a truth table. Nodes are identified by the
 * function they stand for, so the same node keeps its name in other orders. `high` and `low` are
 * the functions left when the variable is 1 or 0; 0n and `one` are the constants.
 */
export function decisionDiagram(table, order) {
    const size = 1 << order.length, one = (1n << BigInt(size)) - 1n, nodes = new Map(), halves = order.map((_, i) => half(i, size));
    (function build(f, level) {
        if (f === 0n || f === one || nodes.has(f)) return;
        const i = order[level], shift = 1n << BigInt(i), above = f & halves[i], below = f & ~halves[i] & one;
        const high = above | above >> shift, low = below | below << shift;
        if (high === low) { build(f, level + 1); return; }
        build(low, level + 1);
        build(high, level + 1);
        nodes.set(f, { f, variable: i, level, high, low }); // children come before their parents
    })(table, 0);
    return { nodes: [...nodes.values()], one, root: table };
}

/**
 * A reversible circuit of NOT, CNOT and Toffoli gates for a decision diagram, node by node
 * (after Wille and Drechsler). A gate { controls, target } flips its target line when all its
 * controls are 1; `node` says which node it comes from. Lines 0 to n - 1 carry the variables,
 * further lines start with a constant.
 */
export function synthesize({ nodes, one, root }, count) {
    const lines = Array(count).fill(null), gates = [], at = new Map(), uses = new Map(), reads = Array(count).fill(0);
    const constant = f => f === 0n || f === one;
    for (const { variable, high, low } of nodes) {
        reads[variable]++;
        for (const f of [high, low]) if (!constant(f)) uses.set(f, (uses.get(f) ?? 0) + 1);
    }
    uses.set(root, (uses.get(root) ?? 0) + 1);
    let node = null;
    const fresh = value => lines.push(value) - 1, flip = (target, ...controls) => gates.push({ controls, target, node });
    /** May the line of f be overwritten now? Not while f, or the variable on that line, is still needed. */
    const last = f => uses.get(f) === 1 && !(at.get(f) < count && reads[at.get(f)] > 0);
    for (const { f, variable: x, high, low } of nodes) {
        node = f;
        reads[x]--;
        if (low === 0n && high === one) at.set(f, x);
        else if (low === one && high === 0n) { const t = fresh(1); flip(t, x); at.set(f, t); }
        else if (low === 0n) { const t = fresh(0); flip(t, x, at.get(high)); at.set(f, t); }
        else if (low === one) { const t = fresh(1); flip(t, x); flip(t, x, at.get(high)); at.set(f, t); }
        else if (high === 0n) { const t = fresh(0), l = at.get(low); flip(t, l); flip(t, x, l); at.set(f, t); }
        else if (high === one) { const t = fresh(0), l = at.get(low); flip(t, l); flip(t, x); flip(t, x, l); at.set(f, t); }
        else {
            // f = low + x (low + high), modulo 2, on copies of the lines that are needed again
            let [h, l] = [at.get(high), at.get(low)];
            if (!last(high)) { const t = fresh(0); flip(t, h); h = t; }
            if (!last(low)) { const t = fresh(0); flip(t, l); l = t; }
            flip(h, l);
            flip(l, x, h);
            at.set(f, l);
        }
        for (const g of [high, low]) if (!constant(g)) uses.set(g, uses.get(g) - 1);
    }
    return { lines, gates, output: at.get(root), cost: gates.reduce((sum, { controls: { length: k } }) => sum + 2 * k * k - 2 * k + 1, 0) };
}

/** Improves an order step by step: each time the best move of one variable to another place, until none helps. */
export function reorder(table, order) {
    const build = order => { const diagram = decisionDiagram(table, order); return { order, diagram, circuit: synthesize(diagram, order.length) }; };
    const steps = [build(order)];
    for (;;) {
        const now = steps.at(-1);
        let best = now;
        now.order.forEach((variable, i) => now.order.forEach((_, k) => {
            if (i === k) return;
            const next = now.order.filter(v => v !== variable);
            next.splice(k, 0, variable);
            const trial = build(next);
            if (trial.circuit.cost < best.circuit.cost) best = trial;
        }));
        if (best === now) return steps;
        steps.push(best);
    }
}
