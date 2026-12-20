// Optimization for Social Good: a nature reserve planned for today, against one planned for
// eight climate futures. Both are found exactly by branch and bound.
//
// The figure follows Haider, Charkhgard and Kwon (2018), A robust optimization approach for
// solving problems in conservation planning (Ecological Modelling 368), which protects species
// without a probability distribution over the uncertain data, and Eaton et al. (2019), who plan
// parcels against sea-level rise and urban growth. The white plan solves the maximal covering
// species problem of today (Church, Stoms and Davis 1996). The gold plan keeps the most species in
// the worst of the futures, the absolute robust criterion of Kouvelis and Yu (1997).
//
// Simplified: a stylized coast of 9 × 6 parcels with five species; eight simulated futures in
// which the sea rises 0.5 to 2 m and the towns grow; a species is kept if the reserve holds one of
// its parcels that stays dry and unbuilt; and a max–min over the futures in place of the
// Bertsimas–Sim model of Haider et al. and the mean–variance portfolio of Eaton et al.

import {
    BLUE, clamp, eased, element, GOLD, integer, label, MIST, polygon, RIVER, short, smooth, steady, stroke, sum, WHITE
} from '../sector-drawings.js';
import { shuffled } from '../sector-solvers.js';

/* ---------------------------------------- Solvers */

/** The number of set bits: species in a mask. */
export const countBits = v => { let n = 0; for (; v; v &= v - 1) n++; return n; };

/**
 * The best reserve of at most `budget` parcels, by branch and bound. Parcel j holds the species in
 * the bits of mask[j] and survives the scenarios in the bits of alive[j]; scenario 0 is today. A
 * species counts in a scenario if the reserve holds at least one of its parcels that survive there.
 *   lead 'today'  the most species today, then the most in the worst future (plan A, white)
 *   lead 'worst'  the most species in the worst future, then the most today (plan B, gold)
 * Further ties: more species over all futures, then more habitat over all scenarios.
 * Returns the parcels (indices), the species counted in every scenario, and the search size.
 */
export function bestReserve({ mask, alive, species, scenarios, budget }, lead) {
    const n = mask.length, S = scenarios, K = species;
    const habitatOf = j => { let v = 0; for (let s = 0; s < S; s++) if (alive[j] >> s & 1) v += countBits(mask[j]); return v; };
    const order = [...mask.keys()].sort((a, b) => habitatOf(b) - habitatOf(a) || a - b), worth = order.map(habitatOf);
    // left[j][s] = species with a parcel from j on that survives scenario s (as bits)
    const left = Array.from({ length: n + 1 }, () => new Int32Array(S));
    for (let j = n - 1; j >= 0; j--) for (let s = 0; s < S; s++) left[j][s] = left[j + 1][s] | (alive[order[j]] >> s & 1 ? mask[order[j]] : 0);
    // One integer per lexicographic key; each weight exceeds everything below it.
    const w1 = S * K * budget + 1, w2 = w1 * ((S - 1) * K + 1), w3 = w2 * (K + 1);
    const held = new Int32Array(S), chosen = [];
    let best = -1, plan = [], nodes = 0, habitat = 0;
    /** The score of the reserve so far, or an upper bound on any reserve below this node. */
    function score(j, room) {
        let today = 0, worst = K, total = 0, extra = 0;
        for (let s = 0; s < S; s++) {
            const kept = countBits(room ? held[s] | left[j][s] : held[s]);
            if (!s) today = kept;
            else { worst = Math.min(worst, kept); total += kept; }
        }
        for (let q = j; q < Math.min(n, j + room); q++) extra += worth[q];
        const [first, second] = lead === 'today' ? [today, worst] : [worst, today];
        return w3 * first + w2 * second + w1 * total + habitat + extra;
    }
    (function visit(j, room) {
        nodes++;
        if (!room || j === n) {
            const value = score(j, 0);
            if (value > best) [best, plan] = [value, [...chosen]];
            return;
        }
        if (score(j, room) <= best) return;
        const saved = Int32Array.from(held), i = order[j];
        for (let s = 0; s < S; s++) if (alive[i] >> s & 1) held[s] |= mask[i];
        habitat += worth[j];
        chosen.push(i);
        visit(j + 1, room - 1);
        chosen.pop();
        habitat -= worth[j];
        held.set(saved);
        visit(j + 1, room);
    })(0, budget);
    plan.sort((a, b) => a - b);
    const counts = Array.from({ length: S }, (_, s) => countBits(plan.reduce((v, j) => v | (alive[j] >> s & 1 ? mask[j] : 0), 0)));
    return { plan, counts, score: best, nodes };
}

/**
 * The sea level at which each cell of a grid floods from its bottom row: the lowest possible highest
 * elevation on a way there through neighboring cells (a priority flood). Cell i is under water at sea
 * level L exactly when the result is below L.
 */
export function floodLevels(elevation, columns) {
    const n = elevation.length, level = new Float64Array(n).fill(Infinity), done = new Uint8Array(n);
    for (let i = n - columns; i < n; i++) level[i] = elevation[i];
    for (let step = 0; step < n; step++) {
        let i = -1;
        for (let j = 0; j < n; j++) if (!done[j] && (i < 0 || level[j] < level[i])) i = j;
        done[i] = 1;
        const c = i % columns, next = [];
        if (c > 0) next.push(i - 1);
        if (c < columns - 1) next.push(i + 1);
        if (i >= columns) next.push(i - columns);
        if (i + columns < n) next.push(i + columns);
        for (const j of next) if (!done[j]) level[j] = Math.min(level[j], Math.max(level[i], elevation[j]));
    }
    return level;
}

/* ---------------------------------------- The coast and its futures */

/** The map: 9 × 6 parcels of 32 units, the sea along the bottom row. */
const coast = { columns: 9, rows: 6, cell: 32, x: 10, y: 24 };
const { columns: COLS, rows: ROWS, cell: CELL } = coast;
const cellsBeside = i => {
    const c = i % COLS, r = Math.floor(i / COLS), out = [];
    if (c > 0) out.push(i - 1);
    if (c < COLS - 1) out.push(i + 1);
    if (r > 0) out.push(i - COLS);
    if (r < ROWS - 1) out.push(i + COLS);
    return out;
};

/**
 * A coast at the bottom, with hills, often a river, one or two towns, five species and eight
 * futures sorted by sea level. Elevations are in metres above today's sea. Null if the sea leaves
 * too little land or a species finds too little habitat.
 */
export function randomCoast(random) {
    const n = COLS * ROWS, K = 5, F = 8;
    const phase = 2 * Math.PI * random(), wave = 0.3 + 0.8 * random(), period = 4 + 5 * random();
    const hills = Array.from({ length: 3 }, () => [COLS * random(), (ROWS - 2) * random(), 1.8 * random() - 0.6, 1 + 1.4 * random()]);
    const river = random() < 0.8, mouth = 1.5 + (COLS - 3) * random(), bend = 0.6 * (random() - 0.5), turn = 2 * Math.PI * random();
    const riverAt = r => mouth + bend * (ROWS - 1 - r) + 0.6 * Math.sin(0.9 * r + turn);
    const elevation = Float64Array.from({ length: n }, (_, i) => {
        const c = i % COLS, r = Math.floor(i / COLS);
        if (r === ROWS - 1) return -0.5; // open sea along the bottom
        let e = 0.9 * (ROWS - 1 - r) - 0.6 + wave * Math.sin(2 * Math.PI * c / period + phase);
        for (const [x, y, h, w] of hills) e += h * Math.exp(-((c - x) ** 2 + (r - y) ** 2) / (2 * w * w));
        if (river) e -= 1.2 * Math.exp(-((c - riverAt(r)) ** 2) / 0.8);
        return e + 0.24 * (random() - 0.5);
    });
    const flood = floodLevels(elevation, COLS), sea = [...flood.keys()].filter(i => flood[i] < 0);
    if (sea.length > COLS + 8) return null;
    const land = [...flood.keys()].filter(i => flood[i] >= 0);
    // A port near the river mouth, and sometimes a town inland.
    const shore = land.filter(i => cellsBeside(i).some(j => flood[j] < 0));
    const fromRiver = new Map(shore.map(i => [i, (river ? Math.abs(i % COLS - riverAt(Math.floor(i / COLS))) : 0) + random()]));
    const towns = [shore.reduce((a, b) => (fromRiver.get(b) < fromRiver.get(a) ? b : a))];
    const far = land.filter(i => Math.floor(i / COLS) <= 2 && Math.abs(i % COLS - towns[0] % COLS) >= 4);
    if (far.length && random() < 0.5) towns.push(far[Math.floor(random() * far.length)]);
    const town = new Uint8Array(n), grow = (urban, amount, cost, wet) => {
        const added = [];
        for (let k = 0; k < amount; k++) {
            const edge = land.filter(i => !urban[i] && !(wet && flood[i] < wet) && cellsBeside(i).some(j => urban[j]));
            if (!edge.length) break;
            const next = edge.reduce((a, b) => (cost(b) < cost(a) ? b : a));
            urban[next] = 1;
            added.push(next);
        }
        return added;
    };
    const away = (center, angle, noise) => i => {
        const dx = i % COLS - center % COLS, dy = Math.floor(i / COLS) - Math.floor(center / COLS), d = Math.hypot(dx, dy) || 1;
        return d - 0.9 * (dx * Math.cos(angle) + dy * Math.sin(angle)) / d + noise[i];
    };
    towns.forEach((center, k) => {
        town[center] = 1;
        grow(town, k ? 1 : integer(random, 1, 2), away(center, 2 * Math.PI * random(), new Float64Array(n)));
    });
    const parcels = land.filter(i => !town[i]);

    // Futures: the sea rises 0.5 to 2 m, and every town grows some cells in some direction.
    const futures = Array.from({ length: F }, () => {
        const level = 0.5 + 1.5 * random(), urban = Uint8Array.from(town);
        const grown = towns.flatMap((center, k) => grow(urban, k ? integer(random, 0, 3) : integer(random, 1, 5),
            away(center, 2 * Math.PI * random(), Float64Array.from({ length: n }, () => 0.6 * random())), level));
        return { level, urban, grown };
    }).sort((a, b) => a.level - b.level);

    // Species: patches of habitat, some near the shore or the towns.
    const nearTown = i => Math.min(...towns.map(t => Math.abs(t % COLS - i % COLS) + Math.abs(Math.floor(t / COLS) - Math.floor(i / COLS))));
    const likes = {
        shore: i => (elevation[i] < 1.3 ? 3 : 0.1), town: i => (nearTown(i) <= 2 ? 3 : 0.1),
        low: i => (elevation[i] < 2.5 ? 2 : 0.2), high: i => (elevation[i] > 2.5 ? 2 : 0.2), any: () => 1
    };
    const kinds = shuffled(['shore', 'shore', 'town', 'low', 'any', 'high'], random).slice(0, K);
    const habitat = kinds.map(kind => {
        const weight = likes[kind], draw = list => { let rest = random() * sum(list.map(weight)); return list.find(i => (rest -= weight(i)) < 0) ?? list[0]; };
        const patch = [draw(parcels)], size = integer(random, 4, 7);
        while (patch.length < size) {
            const edge = parcels.filter(i => !patch.includes(i) && cellsBeside(i).some(j => patch.includes(j)));
            if (!edge.length) break;
            patch.push(draw(edge));
        }
        return patch;
    });
    if (habitat.some(patch => patch.length < 4)) return null;
    return { elevation, flood, sea, land, towns, town, river, riverAt, parcels, futures, habitat, K, F };
}

/** The solver's view: for every parcel with habitat, its species and the futures it survives. */
export function reserveProblem({ parcels, futures, habitat, flood, K, F }, budget) {
    const cells = parcels.filter(i => habitat.some(patch => patch.includes(i)));
    const mask = cells.map(i => habitat.reduce((v, patch, k) => v | (patch.includes(i) ? 1 << k : 0), 0));
    const alive = cells.map(i => futures.reduce((v, { level, urban }, f) => v | (urban[i] || flood[i] < level ? 0 : 1 << (f + 1)), 1));
    return { cells, mask, alive, species: K, scenarios: F + 1, budget };
}

/* ---------------------------------------- Drawing the coast */

const at = i => [coast.x + CELL * (i % COLS), coast.y + CELL * Math.floor(i / COLS)];
const middle = i => at(i).map(v => v + CELL / 2);

/** The radius of the rounded shore, in units. */
const ROUND = 10;

/** Whether the cell at column c and row r is in `set`; beyond the map, the nearest cell counts. */
const within = (set, c, r) => set[clamp(r, 0, ROWS - 1) * COLS + clamp(c, 0, COLS - 1)];

/**
 * The area of a set of cells (0 or 1 by cell) with a soft shore: rounded where it bulges and
 * filled in where it bends inward. Every cell's outline starts at the middle of its top edge.
 */
function areaOf(set) {
    const R = ROUND, out = [];
    for (let i = 0; i < set.length; i++) {
        const c = i % COLS, r = Math.floor(i / COLS), [x, y] = at(i), has = (dc, dr) => within(set, c + dc, r + dr);
        if (set[i]) {
            const round = (dc, dr) => (has(dc, 0) || has(0, dr) ? 0 : R);
            const [ne, se, sw, nw] = [round(1, -1), round(1, 1), round(-1, 1), round(-1, -1)];
            out.push(`M${x + CELL / 2} ${y}H${x + CELL - ne}${ne ? `A${R} ${R} 0 0 1 ${x + CELL} ${y + R}` : ''}V${y + CELL - se}`
                + `${se ? `A${R} ${R} 0 0 1 ${x + CELL - R} ${y + CELL}` : ''}H${x + sw}${sw ? `A${R} ${R} 0 0 1 ${x} ${y + CELL - R}` : ''}`
                + `V${y + nw}${nw ? `A${R} ${R} 0 0 1 ${x + R} ${y}` : ''}Z`);
        } else {
            // Fill in the corners where the area bends around this cell.
            for (const [dc, dr] of [[1, -1], [1, 1], [-1, 1], [-1, -1]]) {
                if (!has(dc, 0) || !has(0, dr) || !has(dc, dr)) continue;
                const vx = x + (dc > 0 ? CELL : 0), vy = y + (dr > 0 ? CELL : 0);
                out.push(`M${vx} ${vy}H${vx - dc * R}A${R} ${R} 0 0 ${dc === dr ? 0 : 1} ${vx} ${vy - dr * R}Z`);
            }
        }
    }
    return out.join('');
}

/**
 * The shore of a set of cells as lines, rounded like areaOf, with the water on their right; with
 * an offset, the line that runs that far out in the water. The map's own edges are not shore.
 */
function shoreOf(set, offset = 0) {
    const R = ROUND, edges = new Map(), key = (c, r, dc, dr) => `${c} ${r} ${dc} ${dr}`;
    const add = (...edge) => edges.set(key(...edge), edge);
    set.forEach((wet, i) => {
        const c = i % COLS, r = Math.floor(i / COLS), dry = (dc, dr) => !within(set, c + dc, r + dr);
        if (!wet) return;
        if (dry(0, -1)) add(c, r, 1, 0);
        if (dry(1, 0)) add(c + 1, r, 0, 1);
        if (dry(0, 1)) add(c + 1, r + 1, -1, 0);
        if (dry(-1, 0)) add(c, r + 1, 0, -1);
    });
    // At the corner where an edge ends: turn right around a bulge, left into a bend, or go on.
    const turnAt = (c, r, dc, dr) => {
        const [rc, rr] = [-dr, dc], wet = (qc, qr) => within(set, c + (qc > 0 ? 0 : -1), r + (qr > 0 ? 0 : -1));
        if (!wet(dc + rc, dr + rr)) return [1, rc, rr];
        if (wet(dc - rc, dr - rr)) return [-1, -rc, -rr];
        return [0, dc, dr];
    };
    const following = new Map([...edges].map(([name, [c, r, dc, dr]]) => {
        const [turn, nc, nr] = turnAt(c + dc, r + dr, dc, dr);
        return [name, { turn, next: edges.get(key(c + dc, r + dr, nc, nr)) }];
    }));
    // A corner of the grid, moved out into the water: to the right of an edge going (dc, dr).
    const point = (c, r, dc, dr) => [coast.x + CELL * c - dr * offset, coast.y + CELL * r + dc * offset], paths = [], seen = new Set();
    const trace = (first, open) => {
        const [c0, r0, dc0, dr0] = first, [x0, y0] = point(c0, r0, dc0, dr0);
        let d = open ? `M${x0} ${y0}` : `M${x0 + dc0 * CELL / 2} ${y0 + dr0 * CELL / 2}`, edge = first;
        for (;;) {
            seen.add(edge);
            const [c, r, dc, dr] = edge, { turn, next } = following.get(key(...edge)), [x, y] = point(c + dc, r + dr, dc, dr);
            if (turn && next) {
                // Around a bulge of the water the curve tightens by the offset; into a bend it widens.
                const [nc, nr] = [next[2], next[3]], [u, v] = point(c + dc, r + dr, nc, nr), radius = R - turn * offset;
                d += `L${x - dc * R} ${y - dr * R}A${radius} ${radius} 0 0 ${turn > 0 ? 1 : 0} ${u + nc * R} ${v + nr * R}`;
            } else if (!next || next === first) d += `L${x} ${y}`;
            if (!next) break;
            if (next === first) { d += 'Z'; break; }
            edge = next;
        }
        paths.push(d);
    };
    const followed = new Set([...following.values()].map(({ next }) => next));
    for (const edge of edges.values()) if (!followed.has(edge)) trace(edge, true);
    for (const edge of edges.values()) if (!seen.has(edge)) trace(edge, false);
    return paths.join('');
}

/** The outline of a river that widens from `from` to `to` units on its way along `points`. */
function riverOutline(points, from, to) {
    const n = points.length, side = sign => points.map(([x, y], k) => {
        const [a, b] = [points[Math.max(0, k - 1)], points[Math.min(n - 1, k + 1)]], length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        const half = sign * (from + (to - from) * k / (n - 1)) / 2;
        return [x - (b[1] - a[1]) / length * half, y + (b[0] - a[0]) / length * half];
    });
    return [...side(1), ...side(-1).reverse()];
}

/**
 * The part of a polygon inside a rectangle, clipped one side at a time (Sutherland and Hodgman).
 * Where the polygon leaves and comes back, the result runs along the side and back, which fills nothing.
 */
function clipped(points, left, top, right, bottom) {
    return [[0, left, 1], [0, right, -1], [1, top, 1], [1, bottom, -1]].reduce((list, [axis, edge, sign]) => {
        const inside = p => sign * (p[axis] - edge) >= 0, out = [];
        list.forEach((p, k) => {
            const q = list.at(k - 1), t = (edge - q[axis]) / (p[axis] - q[axis]);
            if (inside(p) !== inside(q)) out.push([q[0] + t * (p[0] - q[0]), q[1] + t * (p[1] - q[1])]);
            if (inside(p)) out.push(p);
        });
        return out;
    }, points);
}

/** Species marks: circle, triangle, square, diamond, plus. Each has its place in a parcel. */
const markSlots = [[-8.2, -8.2], [8.2, -8.2], [0, 0], [-8.2, 8.2], [8.2, 8.2]];
function speciesMark(k, [x, y], fill, more = {}) {
    const r = 4.4, to = (dx, dy) => `${short(x + dx)} ${short(y + dy)}`;
    if (k === 0) return element('circle', { cx: x, cy: y, r, fill, ...more });
    if (k === 1) return element('path', { d: `M${to(0, -5.2)}L${to(5, 3.8)}L${to(-5, 3.8)}Z`, fill, ...more });
    if (k === 2) return element('rect', { x: x - 3.9, y: y - 3.9, width: 7.8, height: 7.8, fill, ...more });
    if (k === 3) return element('path', { d: `M${to(0, -5.3)}L${to(5.3, 0)}L${to(0, 5.3)}L${to(-5.3, 0)}Z`, fill, ...more });
    return element('path', { d: `M${to(-4.7, 0)}H${short(x + 4.7)}M${to(0, -4.7)}V${short(y + 4.7)}`, stroke: fill, 'stroke-width': 3.2, ...more });
}
const markAt = (k, i) => middle(i).map((v, d) => v + markSlots[k][d]);

/** Buildings in a town block, as [x, y, width, height] inside the cell: three layouts, so that neighbors differ. */
const layouts = [
    [[4, 4, 11, 8], [17, 4, 11, 12], [4, 14, 11, 14], [17, 18, 11, 10]],
    [[4, 4, 7, 7], [13, 4, 7, 7], [22, 4, 6, 7], [4, 13, 7, 6], [13, 13, 15, 6], [4, 21, 11, 7], [17, 21, 11, 7]],
    [[5, 5, 9, 9], [18, 5, 9, 9], [5, 18, 9, 9], [18, 18, 9, 9]]
];
/** A town cell: a dark block that covers the land, with streets around it and buildings on it. */
function townBlock(i, color, opacity, presence = 1) {
    const [x, y] = at(i), houses = layouts[(i + Math.floor(i / COLS)) % layouts.length];
    return element('rect', { x: x + 1.5, y: y + 1.5, width: CELL - 3, height: CELL - 3, rx: 4, fill: BLUE, opacity: presence })
        + element('path', { d: houses.map(([a, b, w, h]) => `M${x + a} ${y + b}h${w}v${h}h-${w}z`).join(''), fill: color, opacity: opacity * presence });
}

/* ---------------------------------------- The scene */

/**
 * Two reserves of 3 parcels on a coast: white keeps the most species today, gold the most in the
 * worst of 8 futures. Then the futures play in order of rising sea, and the bars count the species
 * that each reserve keeps. Null unless white wins today by 1 or 2 species, gold wins the worst case
 * by at least 2, white keeps at least one species in every future, and one future is the worst
 * for both, so that the finished map can show it.
 */
export function planReserve(random, { budget = 3 } = {}) {
    const land = randomCoast(random);
    if (!land) return null;
    const { flood, town, river, riverAt, futures, habitat, F } = land;
    const problem = reserveProblem(land, budget);
    const today = bestReserve(problem, 'today'), robust = bestReserve(problem, 'worst');
    const worst = ({ counts }) => Math.min(...counts.slice(1));
    const [aToday, aWorst, bToday, bWorst] = [today.counts[0], worst(today), robust.counts[0], worst(robust)];
    if (aToday - bToday < 1 || aToday - bToday > 2 || bWorst - aWorst < 2 || aWorst < 1) return null;
    // The finished picture shows a future that is worst for both plans, the one with the highest sea.
    const shown = [...futures.keys()].filter(f => today.counts[f + 1] === aWorst && robust.counts[f + 1] === bWorst).at(-1);
    if (shown === undefined) return null;
    // Each plan's parcels appear in greedy order, and today's bar steps up by the species each one adds.
    const plans = [today, robust].map(({ plan }) => {
        const rest = [...plan], order = [], gains = [];
        let held = 0;
        while (rest.length) {
            const next = rest.reduce((a, b) => (countBits(problem.mask[b] & ~held) > countBits(problem.mask[a] & ~held) ? b : a));
            gains.push(countBits(problem.mask[next] & ~held));
            held |= problem.mask[next];
            order.push(problem.cells[next]);
            rest.splice(rest.indexOf(next), 1);
        }
        return Object.assign(order, { gains });
    });

    const chart = { left: 320, right: 470, bottom: 190, unit: 26, gap: 10 };
    const pitch = (chart.right - chart.left - chart.gap) / (F + 1), bar = (pitch - 3) / 2;
    const column = c => chart.left + pitch * c + (c ? chart.gap : 0);

    // When things happen.
    const showA = 0.3, showB = 1.7, first = 3.5, pace = 0.8, change = 0.32, last = first + F * pace, seconds = last + 0.9;
    const futureAt = time => clamp(Math.floor((time - first) / pace), -1, F - 1);

    // Scenario s: -1 is today, 0 to F - 1 the futures.
    const levelOf = s => (s < 0 ? 0 : futures[s].level), urbanOf = s => (s < 0 ? town : futures[s].urban);
    const wetAt = level => Uint8Array.from(flood, v => +(v < level));
    const lostIn = s => { const wet = wetAt(levelOf(s)), urban = urbanOf(s); return i => +(wet[i] || urban[i]); };
    const [lostLast, lostShown] = [lostIn(F - 1), lostIn(shown)];
    /**
     * Water, with a soft rim on the land along its shore and two water lines out at sea, at the
     * share `part` of its strength. Over a layer of water at the share `under`, the two add up to
     * full strength wherever they overlap, so that a crossfade dims only what changes.
     */
    const water = (set, part, under = 0) => {
        const opacity = full => (under ? 1 - (1 - full) / (1 - full * under) : full * part);
        const [area, rim, lines] = [0.88, 0.26, 0.26].map(opacity);
        return (area < 0.005 ? '' : element('path', { d: areaOf(set), fill: RIVER, opacity: area }))
            + (rim < 0.005 ? '' : element('path', { d: shoreOf(set), fill: 'none', stroke: RIVER, 'stroke-width': 7, 'stroke-linejoin': 'round', opacity: rim }))
            + (lines < 0.005 ? '' : stroke(shoreOf(set, 4) + shoreOf(set, 8), MIST, 0.8, { opacity: lines }));
    };
    const todayShore = shoreOf(wetAt(0));

    // The river runs from the top of the map to the middle of the first sea cell it meets.
    const riverPath = [];
    if (river) for (let r = -0.5; r <= ROWS - 1; r += 0.25) {
        const column = riverAt(r);
        if (column >= -0.5 && column <= COLS - 0.5) riverPath.push([coast.x + CELL * (column + 0.5), coast.y + CELL * (r + 0.5)]);
        if (r === Math.round(r) && flood[r * COLS + clamp(Math.round(column), 0, COLS - 1)] < 0) break;
    }

    // The river runs over the towns and under the species marks; on a cell where a town grows, it is
    // drawn again over the new block.
    const riverEdge = riverPath.length > 1 ? riverOutline(riverPath, 3, 7) : [];
    const riverIn = (left, top, right, bottom) => { const part = clipped(riverEdge, left, top, right, bottom); return part.length < 3 ? '' : polygon(part, { fill: RIVER }); };
    const riverOn = new Map([...new Set(futures.flatMap(({ grown }) => grown))].map(i => [i, riverIn(...at(i), ...at(i).map(v => v + CELL))]));

    // Gentle tints of the land, in bands that rise like contours: higher ground is lighter.
    const towns = land.land.filter(i => town[i]);
    const contours = [-Infinity, 1, 2, 3].map(height => element('path', { d: areaOf(Uint8Array.from(land.elevation, e => +(e >= height))), fill: MIST, opacity: 0.06 }));
    // Dots where parcels meet, instead of grid lines.
    const corners = [];
    for (let c = 1; c < COLS; c++) for (let r = 1; r < ROWS; r++) corners.push(`M${coast.x + CELL * c} ${coast.y + CELL * r}h0`);
    const backdrop = contours.join('')
        + stroke(corners.join(''), MIST, 2.2, { opacity: 0.4 })
        + element('path', { d: areaOf(wetAt(0)), fill: RIVER })
        + towns.map(i => townBlock(i, MIST, 0.9)).join('')
        + riverIn(coast.x, coast.y, coast.x + CELL * COLS, coast.y + CELL * ROWS)
        + habitat.map((patch, k) => patch.map(i => speciesMark(k, markAt(k, i), WHITE)).join('')).join('')
        + stroke(`M${chart.left - 3} ${chart.bottom + 0.5}H${chart.right + 2}`, MIST, 1.3)
        + label([chart.left - 3, chart.bottom + 24], 'today', { 'text-anchor': 'start' }) + label([chart.right + 2, chart.bottom + 24], `${F} futures`, { 'text-anchor': 'end' })
        + label([chart.left - 3, 30], 'species kept', { 'text-anchor': 'start' });

    /**
     * The map at some time: the water, how built up each cell is, and how far
     * each parcel is lost. On the way from one future to the next, the sea rises past cells and
     * new town cells appear one after another. At the end, the map crossfades to the shown future.
     */
    function state(time) {
        if (time >= last) {
            const part = smooth(time, last, 0.5), [before, after] = [urbanOf(F - 1), urbanOf(shown)];
            return {
                water: water(wetAt(levelOf(F - 1)), 1 - part) + water(wetAt(levelOf(shown)), 1, 1 - part),
                urban: i => (before[i] && after[i] ? 1 : before[i] ? 1 - part : after[i] ? part : 0),
                lost: i => (1 - part) * lostLast(i) + part * lostShown(i)
            };
        }
        const to = futureAt(time), from = Math.max(-1, to - 1), part = to < 0 ? 0 : smooth(time, first + pace * to, change);
        const level = levelOf(from) + part * (levelOf(to) - levelOf(from)), wet = wetAt(level);
        const [before, after] = [urbanOf(from), urbanOf(to)], fresh = to < 0 ? [] : futures[to].grown.filter(i => !before[i]);
        const urban = i => (before[i] && after[i] ? 1 : before[i] ? 1 - steady(part, 0, 0.5) : after[i] ? clamp(part * (fresh.length + 1) - fresh.indexOf(i)) : 0);
        return { water: water(wet, 1), urban, lost: i => (wet[i] ? 1 : urban(i)) };
    }

    /** The light column: today, then each future in turn, and at the end the shown future. */
    function light(time) {
        if (time >= last) return column(F) + smooth(time, last, 0.5) * (column(shown + 1) - column(F));
        const now = futureAt(time) + 1;
        return now ? column(now - 1) + smooth(time, first + pace * (now - 1), 0.25) * (column(now) - column(now - 1)) : column(0);
    }

    return {
        alt: `A stylized coast with ${land.parcels.length} land parcels and the habitats of five species, each with its own mark. `
            + `White outlines mark the ${budget} parcels that protect the most species today, and gold marks the ${budget} that protect the most `
            + `in the worst of ${F} simulated futures, in which the sea rises 0.5 to 2 m and towns grow. A species counts as protected when the `
            + `reserve holds one of its parcels that stays dry and unbuilt. Bars count the species each plan protects; the map shows the future `
            + `that is worst for both. In this example, white protects ${aToday} today and ${aWorst} in the worst future; gold protects ${bToday} `
            + `today and ${bWorst} in the worst future.`,
        seconds,
        backdrop,
        draw(time) {
            const { water: wet, urban, lost } = state(time), out = [];
            out.push(element('rect', { x: light(time) - 2, y: chart.bottom - 5 * chart.unit - 6, width: pitch + 1, height: 5 * chart.unit + 6, rx: 2, fill: WHITE, opacity: 0.13 }));
            out.push(wet);
            for (const i of land.land) if (!town[i] && urban(i) > 0.01) out.push(townBlock(i, MIST, 0.55, urban(i)) + (riverOn.get(i) ?? ''));
            if (time > first) out.push(stroke(todayShore, WHITE, 1.4, { 'stroke-dasharray': '2 4', opacity: 0.7 * steady(time, first, 0.3) }));
            // Gold parcels are filled, with their species marked in blue; white ones are outlined around them.
            [1, 0].forEach(p => plans[p].forEach((i, k) => {
                const appear = eased(time, (p ? showB : showA) + 0.3 * k, 0.4);
                if (!appear) return;
                const [x, y] = at(i), gone = lost(i), inset = p ? 3 : 1, size = (CELL - 2 * inset) * (1.5 - 0.5 * appear), d = (CELL - size) / 2;
                const dashed = gone > 0.5 ? { 'stroke-dasharray': '3 3' } : {};
                if (!p) return out.push(element('rect', { x: x + d, y: y + d, width: size, height: size, rx: 3.5, fill: 'none', stroke: WHITE, 'stroke-width': 2, opacity: appear * (1 - 0.5 * gone), ...dashed }));
                out.push(element('rect', { x: x + d, y: y + d, width: size, height: size, rx: 2.5, fill: GOLD, 'fill-opacity': 1 - gone, stroke: GOLD, 'stroke-width': 1.5, opacity: appear, ...dashed }));
                if (appear > 0.6) habitat.forEach((patch, s) => { if (patch.includes(i)) out.push(speciesMark(s, markAt(s, i), BLUE, { opacity: (appear - 0.6) / 0.4 * (1 - gone) })); });
            }));
            // The tally: species kept by each plan, today and in every future shown so far.
            for (let c = 0; c <= F; c++) {
                const grown = c ? eased(time, first + pace * (c - 1) + change, 0.25) : 1;
                if (!grown) continue;
                [today, robust].forEach(({ counts }, p) => {
                    const count = c ? counts[c] * grown : sum(plans[p].gains.map((g, k) => g * eased(time, (p ? showB : showA) + 0.3 * k + 0.15, 0.3)));
                    const high = chart.unit * count, x = column(c) + p * (bar + 1);
                    if (!high) return;
                    out.push(p ? element('rect', { x, y: chart.bottom - high, width: bar, height: high, fill: GOLD })
                        : element('rect', { x: x + 0.8, y: chart.bottom - high + 0.8, width: bar - 1.6, height: Math.max(0, high - 1.6), fill: 'none', stroke: WHITE, 'stroke-width': 1.6 }));
                });
            }
            return out.join('');
        },
        caption(time) {
            if (time < first) return 'White protects the most species today; gold, in the worst of 8 futures.';
            if (time < first + 4 * pace) return `In each future, the sea rises 0.5 to 2 m and ${land.towns.length > 1 ? 'the towns grow' : 'the town grows'}.`;
            if (time < last) return 'Bars count the species each plan keeps, today and in each future.';
            return `Today: white\u00a0${aToday} species, gold\u00a0${bToday}. Worst case: white\u00a0${aWorst}, gold\u00a0${bWorst}.`;
        }
    };
}

/** The figure of the Optimization for Social Good card. */
export const figure = { scenes: [planReserve], seed: 690 };
