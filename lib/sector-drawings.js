// Scenes for the research figures on the home page.
//
// Every scene poses a new random problem, solves it (sector-solvers.js) and draws the solution
// as a function of time. It returns null when the problem does not make a clear picture, for
// example because it is too easy; `pose` tries until one does. The same code runs in the browser
// (sector-figures.js) and writes the still version of each figure (_tools/build-sector-figures.mjs).
//
// A scene has
//   seconds      how long the solution takes to play
//   backdrop     SVG markup that does not change
//   draw(t)      SVG markup t seconds into the solution; Infinity is the finished picture
//   caption(t)   what the figure shows at that moment, one or two short sentences
//   alt          a description for visitors who cannot see the figure
//
// Color roles, shared by all scenes. BLUE must match --sector-figure in css/home.css.
//   WHITE, MIST  the problem
//   GOLD         what the method finds
//   EMBER        danger: past wildfires, accident exposure, congestion

import { alberta, daejeon, naju } from './sector-maps.js';
import { buildRoutes, chooserWeights, coarsen, routePolicy, scoreCut } from './sector-networks.js';
import {
    allCuts, bestAssignment, bestRoutes, blocksOf, boundScore, branchAndBound, clip, cutRepeatedly, distance, findBlocks, floor, greedyKnapsack,
    hull, improveLayout, integerPoints, pairs, permuteIntoBlocks, planPatrol, planPayments, planTruckAndDrone, qaoa, randomizer, relaxation, reorder,
    roadNetwork, routingRelaxation, runFactory, searchBlock, seenBetween, shortestPaths, shortestTour, shuffled, transportByPdhg,
    truthTable, tuneQaoa, vehiclesFor, violations
} from './sector-solvers.js';

export const WIDTH = 480, HEIGHT = 240;
export const BLUE = '#3d5285', WHITE = '#fff', MIST = '#b4c0db', GOLD = '#f4ae33', EMBER = '#f08a6c', RIVER = '#5a73ac';

/* ---------------------------------------- SVG and timing helpers */

export const short = v => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);

export function element(name, attributes, body = '') {
    const list = Object.entries(attributes).map(([key, value]) => ` ${key}="${short(value)}"`).join('');
    return body ? `<${name}${list}>${body}</${name}>` : `<${name}${list}/>`;
}

export const dot = ([cx, cy], r, fill, more) => element('circle', { cx, cy, r, fill, ...more });
export const ringAt = (p, r, color, width, more) => dot(p, r, BLUE, { stroke: color, 'stroke-width': width, ...more });
export const through = points => 'M' + points.map(p => p.map(short).join(' ')).join('L');
export const stroke = (d, color, width, more) => element('path', {
    d, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...more
});
export const polygon = (points, more) => element('path', { d: through(points) + 'Z', 'stroke-linejoin': 'round', ...more });
export const label = ([x, y], text, more) => element('text', { x, y, fill: WHITE, 'text-anchor': 'middle', class: 'sector-label', ...more }, text);
export const square = ([x, y], r = 8) => element('rect', { x: x - r, y: y - r, width: 2 * r, height: 2 * r, fill: WHITE, stroke: BLUE, 'stroke-width': 2 });
export const boxes = (list, size) => list.map(([x, y]) => `M${short(x)} ${short(y)}h${size}v${size}h-${size}z`).join('');

/** A curve drawn up to the fraction `part`. */
export const drawn = (d, part, color, width) =>
    (part <= 0 ? '' : stroke(d, color, width, part < 1 ? { pathLength: 1, 'stroke-dasharray': `${short(part)} 2` } : {}));

export const clamp = (v, low = 0, high = 1) => Math.min(high, Math.max(low, v));

/** Progress from 0 to 1 of a move that starts at `start` and takes `length` seconds. */
export const steady = (time, start, length) => clamp((time - start) / length);
export const eased = (time, start, length) => 1 - (1 - steady(time, start, length)) ** 3;
export const smooth = (time, start, length) => { const s = steady(time, start, length); return s * s * (3 - 2 * s); };

export const between = (p, q, s) => p.map((v, i) => v + s * (q[i] - v));
export const lengthOf = points => points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);

/** The first `length` units of a path through points. */
export function along(points, length) {
    const path = [points[0]];
    for (let i = 1; i < points.length; i++) {
        const step = distance(points[i - 1], points[i]);
        if (length < step) return [...path, between(points[i - 1], points[i], length / step)];
        path.push(points[i]);
        length -= step;
    }
    return path;
}

/** Direction in degrees in which a path ends. */
export function heading(path) {
    for (let i = path.length - 1; i > 0; i--) {
        const [p, q] = [path[i - 1], path[i]];
        if (distance(p, q) > 0.01) return Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI;
    }
    return 0;
}

export const integer = (random, low, high) => low + Math.floor(random() * (high - low + 1));
export const pick = (random, list) => list[Math.floor(random() * list.length)];
export const sum = list => list.reduce((a, b) => a + b, 0);

/** Repeats `make` until it gives a result. */
export function pose(make, random) {
    for (let tries = 0; tries < 100000; tries++) {
        const result = make(random);
        if (result) return result;
    }
    throw new Error(`${make.name} found no suitable problem`);
}

/* Vehicles are seen from above, like the maps. The blue edge sets them off from the routes. */

export const truckIcon = ([x, y], turn) => element('g', { transform: `translate(${short(x)} ${short(y)}) rotate(${short(turn)})` },
    element('rect', { x: -15, y: -9, width: 30, height: 18, rx: 4, fill: BLUE })
    + element('rect', { x: -12.5, y: -6.5, width: 16, height: 13, rx: 1.5, fill: WHITE })
    + element('path', { d: 'M5.5 -6H9.5Q12.5 -6 12.5 -3V3Q12.5 6 9.5 6H5.5Z', fill: WHITE }));

const rotors = [[-6, -6], [6, -6], [-6, 6], [6, 6]];
export const droneIcon = ([x, y]) => element('g', { transform: `translate(${short(x)} ${short(y)})` },
    stroke('M-6 -6L6 6M-6 6L6 -6', BLUE, 6.5)
    + rotors.map(p => dot(p, 5.6, BLUE)).join('')
    + stroke('M-6 -6L6 6M-6 6L6 -6', GOLD, 2.5)
    + rotors.map(p => ringAt(p, 3.6, GOLD, 1.8)).join(''));

/* ---------------------------------------- Agentic OR, scene 1: one problem, three versions of the solver */

/** Give every node of a search tree its place among the leaves, and find the way to the best one. */
function arrange({ nodes, bestNode, best }) {
    let leaves = 0;
    (function place(node) {
        const kids = node.kids.map(i => nodes[i]);
        kids.forEach(place);
        node.across = kids.length ? (kids[0].across + kids[1].across) / 2 : leaves++;
    })(nodes[0]);
    const path = [];
    for (let i = bestNode; i !== null; i = nodes[i].parent) path.unshift(i);
    return { nodes, path, best, leaves, depth: Math.max(...nodes.map(node => node.depth)) };
}

/** A search tree after `seen` nodes, with the fraction `lit` of the path to the best solution. */
function drawTree({ nodes, path, size }, seen, lit) {
    const at = i => nodes[i].at, edges = [], marks = [];
    nodes.forEach((node, i) => {
        const shown = clamp(seen - i);
        if (!shown) return;
        const p = node.parent === null ? node.at : between(at(node.parent), node.at, shown);
        if (node.parent !== null) edges.push(through([at(node.parent), p]));
        if (shown < 1) return; // Draw the edge first, then its node at the destination.
        if (i === path.at(-1) && lit > 0.9) marks.push(dot(p, 5.2 * size, GOLD));
        else if (node.kids.length) marks.push(dot(p, (i ? 3.4 : 5.5) * size, WHITE));
        else marks.push(ringAt(p, 3 * size, MIST, 1.3 * size));
    });
    const way = path.map(at);
    return (edges.length ? stroke(edges.join(''), MIST, 1.3) : '')
        + (lit ? stroke(through(along(way, lit * lengthOf(way))), GOLD, 3 * size) : '') + marks.join('');
}

/** A knapsack problem that gets much easier with a good start and a tighter bound. */
function poseKnapsack(random) {
    const weights = Array.from({ length: 10 }, () => integer(random, 8, 40));
    const values = weights.map(w => w + integer(random, 1, 14));
    const problem = { values, weights, capacity: Math.floor(sum(weights) / 2) };
    const size = branchAndBound(problem).nodes.length;
    if (size < 35 || size > 47) return null;
    const start = greedyKnapsack(problem);
    const searches = [{}, { start }, { start, tight: true }].map(options => branchAndBound(problem, options));
    const [a, b, c] = searches.map(search => search.nodes.length);
    if (searches.some(search => search.bestNode === null) || b > a - 12 || c > b - 4 || c < 11 || c > 21) return null;
    const trees = searches.map(arrange);
    return trees[0].depth <= 9 && trees.every(tree => tree.path.length > 3) && trees;
}

function reviseSolver(random) {
    const rounds = poseKnapsack(random);
    if (!rounds) return null;

    // One scale for all three trees, so that their sizes can be compared.
    const margin = 26, gap = 38, top = 60, bottom = 200, lighting = 0.5, sending = 0.7;
    const spread = sum(rounds.map(round => round.leaves - 1)), total = sum(rounds.map(round => round.nodes.length));
    const across = Math.min(11, (WIDTH - 2 * margin - 2 * gap) / spread);
    const down = Math.min(22, (bottom - top) / Math.max(...rounds.map(round => round.depth)));
    const space = (WIDTH - 2 * margin - across * spread) / 2;
    const pace = 5 / total; // seconds per node, the same in all three
    let left = margin, clock = 0;
    for (const round of rounds) {
        round.size = Math.min(1, across / 9.6); // space for a gold node, a neighboring ring and a small gap
        for (const node of round.nodes) node.at = [left + across * node.across, top + down * node.depth];
        const width = across * (round.leaves - 1);
        round.label = [left + width / 2, top + down * round.depth + 27];
        left += width + space;
        round.start = clock;
        round.solved = clock + pace * round.nodes.length;
        clock = round.solved + lighting + sending;
    }
    const sizes = rounds.map(round => round.nodes.length);
    return {
        alt: `Three solvers find the same best knapsack value of ${rounds[0].best}. Adding a greedy start, then a tighter upper bound, reduces the search from ${sizes[0]} to ${sizes[1]} to ${sizes[2]} nodes in this example. Gold marks the best path.`,
        seconds: clock - sending,
        backdrop: '',
        draw: time => rounds.map((round, r) => {
            const seen = (time - round.start) / pace, count = clamp(Math.floor(seen), 0, round.nodes.length);
            let out = count ? drawTree(round, seen, eased(time, round.solved, lighting)) : '';
            if (count > 1) out += label(round.label, `${count} nodes`);
            // The revision: from the finished search to the next version of the solver.
            const next = rounds[r + 1], sent = eased(time, round.solved + lighting, sending);
            if (next && sent) {
                const [x, y] = round.nodes[0].at, [u] = next.nodes[0].at, reach = (u - x) * 0.22;
                out += drawn(`M${short(x)} ${y - 12}C${short(x)} 14 ${short(x + reach)} 16 ${short((x + u) / 2)} 16`
                    + `S${short(u)} 14 ${short(u)} ${y - 12}`, sent, GOLD, 2);
                if (sent > 0.97) out += stroke(through([[u - 5.5, y - 18.5], [u, y - 11.5], [u + 5.5, y - 18.5]]), GOLD, 2);
            }
            return out;
        }).join(''),
        caption(time) {
            if (time < rounds[0].solved + lighting) return 'How much value can a knapsack hold within its weight limit?';
            if (time < rounds[1].solved + lighting) return 'A greedy start packs the most value per unit of weight first.';
            if (time < rounds[2].solved) return 'A tighter upper bound rules out more branches early.';
            return `All three find the same best value of ${rounds[0].best} with fewer nodes each time.`;
        }
    };
}

/* ---------------------------------------- Agentic OR, scene 2: blocks hidden in the constraint matrix */

/** A matrix made of blocks and a few rows that link them, with rows and columns shuffled. */
function hideBlocks(random) {
    const count = integer(random, 3, 4), heights = [], widths = [];
    for (let k = 0; k < count; k++) {
        heights.push(integer(random, 4, count === 3 ? 6 : 5));
        widths.push(integer(random, 6, count === 3 ? 10 : 8));
    }
    const columns = widths.flatMap((w, k) => Array(w).fill(k)), rows = [];
    heights.forEach((h, k) => {
        for (let i = 0; i < h; i++) rows.push(columns.map(c => (c === k && random() < 0.5 ? integer(random, 1, 9) : 0)));
    });
    for (let k = 0; k + 1 < count; k++) { // links two neighboring blocks, sometimes more
        rows.push(columns.map(c => ((c === k || c === k + 1 || (k === 0 && count > 3)) && random() < 0.4 ? integer(random, 1, 9) : 0)));
    }
    const rowOrder = rows.map((_, i) => [random(), i]).sort((a, b) => a[0] - b[0]).map(a => a[1]);
    const columnOrder = columns.map((_, j) => [random(), j]).sort((a, b) => a[0] - b[0]).map(a => a[1]);
    return { count, matrix: rowOrder.map(i => columnOrder.map(j => rows[i][j])) };
}

/** A hidden block structure, the permutations that reveal it, and a problem for every block. */
function poseBlocks(random) {
    const { count, matrix } = hideBlocks(random);
    if (matrix.some(row => row.filter(Boolean).length < 2) || matrix[0].some((_, j) => matrix.every(row => !row[j]))) return null;
    const found = findBlocks(matrix, 0.45).at(-1), { blocks, relaxed } = found;
    if (blocks.length !== count || relaxed.length !== count - 1 || blocks.some(block => block.rows.length < 3)) return null;
    const permuted = permuteIntoBlocks(matrix, found, 4);
    if (!permuted || permuted.steps.length < 6) return null; // two to four rounds
    const searches = [];
    for (const block of blocks) { // values that make the search neither trivial nor too large to draw
        for (let tries = 0; tries < 12; tries++) {
            const tree = searchBlock({
                values: block.columns.map(() => integer(random, 5, 20)),
                rows: block.rows.map(i => block.columns.map(j => matrix[i][j])),
                limits: block.rows.map(i => Math.floor(0.5 * sum(matrix[i])))
            });
            // Leave at least six drawing units between adjacent leaves, even with four trees.
            if (tree.nodes.length < 11 || tree.nodes.length > (count === 4 ? 15 : 19)) continue;
            const arranged = arrange(tree);
            if (arranged.path.length < 3) continue;
            searches.push(arranged);
            break;
        }
        if (searches.length <= blocks.indexOf(block)) return null;
    }
    return { matrix, blocks, relaxed, ...permuted, searches };
}

function splitMatrix(random) {
    const problem = poseBlocks(random);
    if (!problem) return null;
    const { matrix, blocks, relaxed, steps, order, searches } = problem;
    const places = steps.map(({ rows, columns }) => {
        const row = [], column = [];
        rows.forEach((i, k) => { row[i] = k; });
        columns.forEach((j, k) => { column[j] = k; });
        return { row, column };
    });
    const groups = order.map(b => blocks[b]), first = list => Math.min(...list);

    const cell = Math.min(10, 206 / matrix.length, 240 / matrix[0].length), left = 22, top = (HEIGHT - cell * matrix.length) / 2;
    const right = left + cell * matrix[0].length, entries = matrix.flatMap((row, i) => row.flatMap((v, j) => (v ? [[i, j]] : [])));
    // One permutation after another; the last one takes the linking rows to the bottom.
    const turns = steps.length - 2, rounds = turns / 2, wait = 0.9, pace = clamp(4.6 / turns, 0.6, 0.95), sorted = wait + pace * turns;
    const begins = k => (k < turns ? wait + pace * k : sorted + 0.5), found = sorted + 1.3, searching = found + 1.1, length = 3;
    const slot = (HEIGHT - 20) / groups.length;
    const parts = groups.map((group, g) => {
        const tree = searches[order[g]], start = [right + 34, 10 + slot * (g + 0.5)], high = slot - 10;
        const x = left + cell * first(group.columns.map(j => places.at(-1).column[j])), y = top + cell * first(group.rows.map(i => places.at(-1).row[i]));
        const down = (WIDTH - 22 - start[0]) / Math.max(...searches.map(search => search.depth));
        const step = Math.min(8, high / (tree.leaves - 1)), middle = tree.nodes[0].across;
        const edge = clamp(start[1] - step * middle, start[1] - high / 2, start[1] + high / 2 - step * (tree.leaves - 1));
        tree.size = Math.min(0.82, step / 9.6);
        for (const node of tree.nodes) node.at = [start[0] + down * node.depth, edge + step * node.across];
        return { tree, x, y, width: cell * group.columns.length, height: cell * group.rows.length };
    });

    return {
        alt: 'The nonzero entries of a constraint matrix. Its columns and rows are permuted in turn until blocks appear along the diagonal, and the few rows that link the blocks move to the bottom. Each block has a small search tree of its own.',
        seconds: searching + length + 0.5,
        backdrop: '',
        draw(time) {
            const turn = time < sorted ? Math.floor(clamp((time - wait) / pace, 0, turns - 1)) : turns, [from, to] = [places[turn], places[turn + 1]];
            const travel = turn < turns ? pace - 0.1 : 0.7, lifted = Math.min(steady(time, begins(turn), 0.12), 1 - steady(time, begins(turn) + travel - 0.12, 0.12));
            // Rows and columns leave one after another, so that each of them can be seen moving.
            const move = (key, v) => {
                const delay = 0.35 * travel * to[key][v] / to[key].length;
                return from[key][v] + smooth(time, begins(turn) + delay, 0.65 * travel) * (to[key][v] - from[key][v]);
            };
            const row = matrix.map((_, i) => top + cell * move('row', i) + 0.6), column = matrix[0].map((_, j) => left + cell * move('column', j) + 0.6);
            const size = short(cell - 1.2), split = eased(time, found, 0.6), out = [], gold = new Set(time < sorted ? [] : relaxed);
            out.push(element('rect', {
                x: left - 4, y: top - 4, width: right - left + 8, height: cell * matrix.length + 8, rx: 2, fill: 'none', stroke: MIST, 'stroke-width': 1.5
            }));
            if (lifted > 0) { // the farther a row or column moves, the brighter its strip; at the end, only the linking rows
                const strip = (key, v, box) => {
                    const way = Math.abs(to[key][v] - from[key][v]);
                    if (way && (turn < turns || gold.has(v))) out.push(element('rect', { ...box, fill: turn < turns ? WHITE : GOLD, opacity: 0.32 * lifted * clamp(way / 6, 0.15) }));
                };
                column.forEach((x, j) => strip('column', j, { x, y: top, width: size, height: cell * matrix.length }));
                row.forEach((y, i) => strip('row', i, { x: left, y, width: right - left, height: size }));
            }
            if (split) {
                for (const { x, y, width, height } of parts) {
                    out.push(element('rect', { x: x - 1, y: y - 1, width: width + 2, height: height + 2, rx: 2, fill: WHITE, opacity: 0.2 * split }));
                }
            }
            const at = ([i, j]) => [column[j], row[i]];
            out.push(element('path', { d: boxes(entries.filter(([i]) => !gold.has(i)).map(at), size), fill: WHITE }));
            if (gold.size) out.push(element('path', { d: boxes(entries.filter(([i]) => gold.has(i)).map(at), size), fill: GOLD }));
            // The matrix stands in the middle until its blocks need room for their trees.
            const aside = ((left + WIDTH - right) / 2 - left) * (1 - smooth(time, found, 0.8));
            if (aside) out.splice(0, out.length, element('g', { transform: `translate(${short(aside)} 0)` }, out.join('')));
            for (const { tree, x, y, width, height } of parts) {
                const reach = eased(time, found + 0.8, 0.4);
                if (!reach) continue;
                const edge = [x + width + 3, y + height / 2];
                out.push(stroke(through([edge, between(edge, tree.nodes[0].at, reach)]), MIST, 1.3, { 'stroke-dasharray': '1 4' }));
                const pace = length / Math.max(...searches.map(search => search.nodes.length));
                if (time > searching) out.push(drawTree(tree, (time - searching) / pace, eased(time, searching + pace * tree.nodes.length, 0.5)));
            }
            return out.join('');
        },
        caption(time) {
            if (time >= searching) return `With the gold rows relaxed, solve ${blocks.length} blocks separately.`;
            if (time >= sorted) return `The ${relaxed.length} gold rows link the blocks. Set them aside for now.`;
            if (time < wait) return 'Squares show which variables each constraint uses.';
            return `Round ${Math.floor((time - wait) / pace / 2) + 1} of ${rounds}. Reorder the columns, then the rows.`;
        }
    };
}

/* ---------------------------------------- Agentic OR, scene 3: bounds that score what the agent proposes */

/** The share of the picture that only one of two block structures covers. Their relaxed rows are at the bottom. */
function unlike(one, other, size) {
    const [a, b] = [one, other].map(blocks => {
        let end = 0;
        return blocks.flatMap(({ rows, columns }) => { const span = [end, end += columns.length]; return rows.map(() => span); });
    });
    return sum(Array.from({ length: size[0] }, (_, i) => {
        const [p, q] = [a[i] ?? [0, 0], b[i] ?? [0, 0]];
        return p[1] - p[0] + q[1] - q[0] - 2 * Math.max(0, Math.min(p[1], q[1]) - Math.max(p[0], q[0]));
    })) / size[0] / size[1];
}

/**
 * An assignment problem, three relaxations of it, and a fourth that improves on the best. A machine
 * can do only some of the jobs, so that the matrix falls into different blocks for every proposal.
 */
function poseRelaxations(random) {
    const count = 10, effort = 12000, jobs = [...Array(count).keys()], machines = [0, 1, 2, 3, 4];
    const able = jobs.map(() => { // neighboring machines
        const size = pick(random, [1, 2, 2, 3]), from = integer(random, 0, machines.length - size);
        return machines.slice(from, from + size);
    });
    if (machines.some(m => able.filter(list => list.includes(m)).length < 2)) return null;

    // One row per job, then one per machine. Every column is a job on a machine that can do it.
    const pairs = machines.flatMap(m => jobs.filter(j => able[j].includes(m)).map(j => [j, count + m]));
    const matrix = [...jobs, ...machines.map(m => count + m)].map(i => pairs.map(pair => (pair.includes(i) ? 1 : 0)));

    // A relaxation is the set of rows that it prices out. All of them split the matrix, and no two look alike.
    const some = (list, low, high) => shuffled(list, random).slice(0, integer(random, low, high));
    const propose = rows => ({ rows, blocks: blocksOf(matrix, rows).sort((a, b) => !a.rows.length - !b.rows.length) });
    const splits = ({ rows, blocks }) => rows.length && blocks.filter(block => block.rows.length).length > 1;
    const differ = list => list.every((a, k) => list.slice(0, k).every(b => unlike(a.blocks, b.blocks, [matrix.length, pairs.length]) > 0.17));
    const room = machines.map(m => count + m), everything = [...jobs, ...room], borders = machines.slice(1);
    const across = borders => jobs.filter(j => borders.some(b => able[j][0] < b && able[j].at(-1) >= b));
    const families = [jobs, room, across(some(borders, 1, 1)), across(some(borders, 2, 2)), [...some(jobs, 1, 3), ...some(room, 1, 2)]];
    const proposals = shuffled(families, random).slice(0, 3).map(propose);
    if (!proposals.every(splits) || !differ(proposals)) return null;

    const load = machines.map(m => jobs.map(j => (able[j].includes(m) ? integer(random, 5, 20) : 0)));
    const cost = load.map(row => row.map(a => (a ? 35 - a + integer(random, -6, 6) : Infinity)));
    const problem = { cost, load, room: load.map(row => Math.floor(0.55 * sum(row))) };
    const target = bestAssignment(problem), base = sum(jobs.map(j => Math.min(...cost.map(row => row[j]))));
    if (target === Infinity || target - base < 12) return null;
    const evaluate = proposal => {
        const { rows } = proposal, steps = relaxation(problem, { jobs: rows.filter(i => i < count), machines: rows.filter(i => i >= count).map(i => i - count) }, target, effort);
        return { ...proposal, steps, score: boundScore(steps, base, target, effort) };
    };
    const tries = proposals.map(evaluate), best = tries.reduce((a, b) => (b.score > a.score ? b : a));
    const scores = tries.map(({ score }) => score).sort((a, b) => a - b);
    if (scores[1] - scores[0] < 0.05 || scores[2] - scores[1] < 0.05 || scores[0] < 0.1) return null;
    for (let k = 0; k < 20; k++) { // the revision adds or drops a few rows of the best proposal
        const flip = some(everything, 1, 3), proposal = propose(everything.filter(i => best.rows.includes(i) !== flip.includes(i)));
        if (!splits(proposal) || !differ([...tries, proposal])) continue;
        const next = evaluate(proposal);
        if (next.score > best.score + 0.04) return { matrix, effort, target, base, best: tries.indexOf(best), tries: [...tries, next] };
    }
    return null;
}

function scoreRelaxations(random) {
    const problem = poseRelaxations(random);
    if (!problem) return null;
    const { matrix, effort, target, base, best, tries } = problem, high = 45.5, wide = 105, cell = [wide / matrix[0].length, high / matrix.length];
    const left = 22, spot = k => 13 + k * (high + 11), chart = { left: 196, right: 458, top: 36, bottom: 214 };
    const x = used => chart.left + (chart.right - chart.left) * Math.min(1, used / effort);
    const y = bound => chart.bottom - (chart.bottom - chart.top) * clamp((bound - base) / (target - base));

    // Each proposal has its own order of rows and columns: blocks along the diagonal, relaxed rows at the bottom.
    const entries = matrix.flatMap((row, i) => row.flatMap((v, j) => (v ? [[i, j]] : [])));
    const placesOf = order => order.reduce((at, v, k) => { at[v] = k; return at; }, []);
    const layouts = tries.map(({ rows, blocks }) => {
        const row = placesOf([...blocks.flatMap(block => block.rows), ...rows]), column = placesOf(blocks.flatMap(block => block.columns));
        const frames = blocks.filter(block => block.rows.length).map(block => [column[block.columns[0]], row[block.rows[0]], block.columns.length, block.rows.length]);
        return { rows, row, column, frames };
    });
    const posed = tries.map(({ rows }) => ({ rows, row: matrix.map((_, i) => i), column: matrix[0].map((_, j) => j), frames: [] }));
    const curves = tries.map(({ steps }) => {
        const points = [[x(0), y(base)]];
        for (const { used, bound } of steps) {
            if (used > effort || short(y(bound)) >= short(points.at(-1)[1])) continue;
            points.push([x(used), points.at(-1)[1]], [x(used), y(bound)]);
        }
        return [...points, [chart.right, points.at(-1)[1]]];
    });
    const sorting = 1.1, first = 2, pace = 1.55, scoring = 1.25, revising = first + 3 * pace + 0.1, last = revising + 1.6;
    const begin = k => (k < 3 ? first + pace * k : last);
    /** The matrix on its way from one layout to another. */
    const draft = (from, to, part, top, gold, opacity) => {
        const at = key => from[key].map((v, i) => v + part * (to[key][i] - v)), [row, column] = [at('row'), at('column')];
        const { rows } = part < 0.5 ? from : to, size = cell.map(v => v - 0.8), color = gold ? GOLD : WHITE;
        const area = (x, y, w, h) => `M${short(x)} ${short(y)}h${short(w)}v${short(h)}h${short(-w)}z`;
        const marks = list => list.map(([i, j]) => area(left + cell[0] * column[j] + 0.4, top + cell[1] * row[i] + 0.4, ...size)).join('');
        const shade = ({ frames }, opacity) => (opacity > 0 ? element('path', {
            d: frames.map(([x, y, w, h]) => area(left + cell[0] * x, top + cell[1] * y, cell[0] * w, cell[1] * h)).join(''), fill: color, opacity: 0.3 * opacity
        }) : '');
        return element('g', { opacity },
            element('rect', { x: left - 3, y: top - 3, width: wide + 6, height: high + 6, rx: 2, fill: BLUE, stroke: gold ? GOLD : MIST, 'stroke-width': gold ? 2.2 : 1 })
            + shade(from, 1 - 2 * part) + shade(to, 2 * part - 1)
            + element('path', { d: marks(entries.filter(([i]) => rows.includes(i))), fill: MIST, opacity: 0.5 })
            + element('path', { d: marks(entries.filter(([i]) => !rows.includes(i))), fill: color }));
    };

    return {
        alt: `A simulated agent tests three ways to relax constraints in an assignment problem. The score is the share of the chart under each lower bound, from a starting value of ${base} to the known optimum of ${target}. Revising proposal ${best + 1} gives the highest score in this example.`,
        seconds: last + scoring + 0.4,
        backdrop: stroke(`M${chart.left} ${chart.top - 12}V${chart.bottom}H${chart.right}`, MIST, 1.3)
            + stroke(`M${chart.left} ${chart.top}H${chart.right}`, WHITE, 1.5, { 'stroke-dasharray': '2 5' })
            + label([chart.left, chart.top - 9], 'lower bound', { 'text-anchor': 'start' })
            + label([chart.right, chart.top - 9], `optimum ${target}`, { 'text-anchor': 'end' })
            + label([chart.left, chart.bottom + 18], base, { 'text-anchor': 'start' })
            + label([chart.right, chart.bottom + 18], 'effort', { 'text-anchor': 'end' }),
        draw(time) {
            const done = tries.map((_, k) => time >= begin(k) + scoring);
            const leader = tries.reduce((top, { score }, k) => (done[k] && (top < 0 || score > tries[top].score) ? k : top), -1);
            const lines = [], list = [];
            tries.forEach(({ score, steps }, k) => {
                const part = smooth(time, begin(k), scoring), gold = k === leader;
                if (k < 3) list.push(draft(posed[k], layouts[k], smooth(time, sorting, 0.8), spot(k), gold, steady(time, 0.1 + 0.3 * k, 0.3)));
                else if (time > revising) { // a copy of the best proposal moves down, then some rows change
                    const moved = smooth(time, revising, 0.7);
                    list.push(draft(layouts[best], layouts[3], smooth(time, revising + 0.7, 0.8), spot(best) + moved * (spot(3) - spot(best)), gold, 1));
                }
                if (!part) return;
                const used = effort * part, earned = done[k] ? score : boundScore(steps, base, target, effort, used);
                list.push(label([left + wide + 27, spot(k) + high / 2 + 5.5], earned.toFixed(2), gold ? { fill: GOLD } : {}));
                const end = x(used), path = curves[k].filter(p => p[0] <= end);
                path.push([end, path.at(-1)[1]]);
                const shape = through(path);
                if (gold || !done[k]) {
                    lines[gold ? 1 : 2] = element('path', { d: `${shape}V${chart.bottom}H${chart.left}Z`, fill: gold ? GOLD : WHITE, opacity: gold ? 0.22 : 0.16 })
                        + stroke(shape, gold ? GOLD : WHITE, gold ? 3 : 2.2);
                } else lines[0] = (lines[0] ?? '') + stroke(shape, MIST, 1.3);
            });
            return lines.join('') + list.join('');
        },
        caption(time) {
            if (time < first) return 'A simulated agent tests which constraints to relax.';
            if (time < revising) return 'The shaded area shows the score. Earlier gains count more.';
            if (time < last + scoring) return `The agent revises proposal ${best + 1}, the best of the first three.`;
            return `In this run, the revision lifts the score from ${tries[best].score.toFixed(2)} to ${tries[3].score.toFixed(2)}.`;
        }
    };
}

/* ---------------------------------------- ML for mathematical optimization, scene 1: a network that chooses cuts */

const plane = { unit: 34, x: 20, y: 228, columns: 10, rows: 6 };
const dial = { center: [34, 34], radius: 19 };
const onPlane = ([x, y]) => [plane.x + plane.unit * x, plane.y - plane.unit * y];

/** The stretch of the line a*x + b*y = c inside a polygon, a little longer at both ends. */
function chord(shape, row, extra) {
    const ends = clip(clip(shape, row), row.map(v => -v)).map(onPlane).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const [p, q] = [ends[0], ends.at(-1)], s = extra / (distance(p, q) || 1);
    return [between(p, q, -s), between(q, p, -s)];
}

const areaOf = shape => Math.abs(sum(shape.map((p, i) => p[0] * shape.at(i - 1)[1] - shape.at(i - 1)[0] * p[1]))) / 2;

/** A polygon and an objective that take many cuts, with slices large enough to see. */
function poseCuts(random) {
    const corners = hull(Array.from({ length: 6 }, () => [0.1 + 9 * random(), 0.1 + 5.5 * random()]));
    if (corners.length < 4 || corners.some(p => onPlane(p)[0] + onPlane(p)[1] < 112)) return null;
    if (corners.some((p, i) => distance(p, corners.at(i - 1)) < 1.4) || areaOf(corners) < 15) return null;
    const angle = integer(random, 0, 71) * 5, turn = angle * Math.PI / 180, cost = [Math.cos(turn), Math.sin(turn)];
    const value = p => cost[0] * p[0] + cost[1] * p[1], largest = list => list.reduce((top, v, k) => (v > list[top] ? k : top), 0);
    const solved = cutRepeatedly(corners, cost, { rounds: 13, random, distinct: true, choose: looks => largest(looks.map(look => scoreCut(look).at(-1)[0])) });
    if (!solved.best || solved.steps.length < 7 || solved.steps.some(step => step.offers.length !== 4)) return null;
    const removed = solved.steps.map(step => areaOf(step.before) - areaOf(step.shape));
    if (sum(removed) < 3.2 || removed.filter(a => a > 0.1).length < 5) return null;
    return { corners, angle, value, ...solved };
}

/** Where the neurons are, from five inputs on the left to the score on the right. */
const neurons = [[5, 366], [6, 396], [6, 426], [1, 456]].map(([count, x]) => Array.from({ length: count }, (_, i) => [x, 92 + 25 * (i - (count - 1) / 2)]));

/** The network while it looks at one cut: connections and neurons shine as much as they carry. */
function drawNetwork(values, glow) {
    const out = [];
    chooserWeights.forEach((matrix, l) => matrix.forEach((row, i) => row.forEach((weight, j) => {
        const carried = values ? Math.min(1, Math.abs(weight * values[l][j]) / 1.6) : 0;
        out.push(stroke(through([neurons[l][j], neurons[l + 1][i]]), carried > 0.25 && glow ? WHITE : MIST, 0.7 + 1.1 * glow * carried, { opacity: 0.22 + 0.7 * glow * carried }));
    })));
    neurons.forEach((layer, l) => layer.forEach((p, i) => {
        const value = values ? glow * Math.min(1, Math.abs(l === 3 ? 1 : values[l][i])) : 0;
        out.push(ringAt(p, 5, MIST, 1.4), dot(p, 4.4, WHITE, { opacity: value }));
    }));
    return out.join('');
}

function cutRounds(random) {
    const problem = poseCuts(random);
    if (!problem) return null;
    const { corners, angle, value, points, steps, best } = problem;
    const cuts = steps.map(({ peak, cut, offers, looks, chosen, before, shape }) => {
        const signals = looks.map(scoreCut), scores = signals.map(layers => layers.at(-1)[0]), top = Math.max(...scores);
        return {
            peak: onPlane(peak), line: chord(before, cut, 14), edge: chord(before, cut, 0), shape, chosen, signals,
            removed: clip(before, cut.map(v => -v)).map(onPlane), offers: offers.map(row => chord(before, row, 14)),
            bars: scores.map(score => 0.06 + 0.94 * Math.exp(0.7 * (score - top)))
        };
    });
    // Even distinct cuts can look like a single line at card size.
    const overlap = ([p, q], line) => line.some((a, i) => distance(a, p) < 1.5 && distance(line[1 - i], q) < 1.5);
    if (cuts.some(({ offers }) => offers.some((line, i) => offers.slice(0, i).some(other => overlap(line, other))))) return null;
    const gap = k => 1 - (value(steps[k]?.peak ?? best) - value(best)) / (value(steps[0].peak) - value(best));
    // The first round is slow enough to follow, the others are faster.
    const slow = 2.5, fast = Math.min(1.2, 9.4 / (cuts.length - 1)), length = k => (k ? fast : slow);
    const start = k => 0.5 + (k ? slow + fast * (k - 1) : 0), chosenAt = k => start(k) + 0.62 * length(k);
    const inside = new Set(points.map(String)), turn = angle * Math.PI / 180, tip = [
        dial.center[0] + dial.radius * Math.cos(turn), dial.center[1] - dial.radius * Math.sin(turn)
    ];
    const lattice = [];
    for (let x = 0; x < plane.columns; x++) {
        for (let y = 0; y < plane.rows; y++) {
            const p = onPlane([x, y]);
            if (distance(p, dial.center) > dial.radius + 10) lattice.push(inside.has(String([x, y])) ? dot(p, 3.8, WHITE) : dot(p, 1.7, MIST));
        }
    }

    return {
        alt: 'The arrow points toward better solutions. A neural network ranks four candidate cuts in each round. The top cut removes a fractional corner while keeping all feasible grid points. The gold dot marks the best grid point.',
        seconds: start(cuts.length) + 0.4,
        // The objective: the direction in which the plan should improve.
        backdrop: polygon(corners.map(onPlane), { fill: 'none', stroke: MIST, 'stroke-width': 1.3, 'stroke-opacity': 0.7 })
            + ringAt(dial.center, dial.radius, MIST, 1.3) + stroke(through([dial.center, between(dial.center, tip, 0.6)]), WHITE, 2.5)
            + element('path', {
                d: `M${short(tip[0] + 4)} ${short(tip[1])}l-12 -6v12z`, fill: WHITE, transform: `rotate(${-angle} ${tip.map(short).join(' ')})`
            }) + dot(dial.center, 2.5, WHITE),
        draw(time) {
            let shape = corners, marker = cuts[0].peak, network = drawNetwork(null, 0), bars = '';
            const fading = [], past = [], now = [];
            cuts.forEach((cut, k) => {
                const whole = length(k), offered = eased(time, start(k), 0.1 * whole), chosen = eased(time, chosenAt(k), 0.16 * whole);
                const gone = eased(time, chosenAt(k) + 0.14 * whole, 0.22 * whole), aged = eased(time, start(k + 1), 0.35);
                if (offered && (time < start(k + 1) || k === cuts.length - 1)) {
                    // The network looks at one candidate after the other.
                    const turns = (time - start(k) - 0.08 * whole) / (0.5 * whole / cut.offers.length), looking = Math.floor(turns);
                    if (turns >= 0 && looking < cut.offers.length) network = drawNetwork(cut.signals[looking], 1);
                    else if (turns >= 0) network = drawNetwork(cut.signals[cut.chosen], 1 - 0.8 * gone);
                    cut.offers.forEach((offer, i) => {
                        const active = i === looking && !chosen;
                        if (chosen < 1) now.push(stroke(through(offer), active ? WHITE : MIST, active ? 2.6 : 1.2, { opacity: (active ? 1 : 0.75) * offered * (1 - chosen) }));
                        bars += element('rect', { x: 366, y: 184 + 12 * i, width: 94, height: 7, rx: 1, fill: WHITE, opacity: 0.14 });
                        const part = clamp(turns - i);
                        if (part) bars += element('rect', { x: 366, y: 184 + 12 * i, width: 94 * part * cut.bars[i], height: 7, rx: 1, fill: i === cut.chosen && chosen ? GOLD : WHITE, opacity: i === cut.chosen || !chosen ? 1 : 0.6 });
                    });
                }
                if (gone) {
                    shape = cut.shape;
                    marker = between(cut.peak, cuts[k + 1]?.peak ?? onPlane(best), gone);
                    if (gone < 1) fading.push(polygon(cut.removed, { fill: GOLD, 'fill-opacity': 0.5 * (1 - gone) }));
                }
                if (chosen && aged < 1) {
                    const line = [0, 1].map(e => between(cut.line[e], cut.edge[e], aged));
                    now.push(stroke(through([line[0], between(...line, chosen)]), GOLD, 3.5 - 1.7 * aged));
                } else if (aged) past.push(cut.edge);
            });
            const solved = eased(time, start(cuts.length), 0.3);
            return polygon(shape.map(onPlane), { fill: WHITE, 'fill-opacity': 0.2, stroke: WHITE, 'stroke-width': 2 })
                + fading.join('') + past.map(edge => stroke(through(edge), GOLD, 1.8, { opacity: 0.75 })).join('') + now.join('') + lattice.join('')
                + (solved ? dot(marker, 5.5 + 2 * solved, GOLD) : ringAt(marker, 5, WHITE, 2.2)) + network + bars;
        },
        caption(time) {
            const k = cuts.findIndex((_, i) => time < start(i + 1));
            if (k < 0) return `The network chose ${cuts.length} cuts to reach the best integer point.`;
            if (!k) return 'A neural network ranks four cuts that keep all feasible grid points.';
            const percent = 100 * gap(k);
            const closed = percent >= 99.5 && percent < 100 ? 'over 99' : percent > 0 && percent < 0.5 ? 'under 1' : Math.round(percent);
            return `${k} ${k === 1 ? 'cut' : 'cuts'} closed ${closed}% of the gap to the best grid point.`;
        }
    };
}

/* ---------------------------------------- ML for mathematical optimization, scene 2: a network that finds cuts for routing */

/** Customers with room between them, a depot, and distances in a box. Place 0 is the depot. */
function placeCustomers(random, count, { x, y, width, height }, apart = 30) {
    const places = [[x + width * (0.3 + 0.4 * random()), y + height * (0.3 + 0.4 * random())]];
    for (let tries = 0; places.length <= count; tries++) {
        if (tries > 400) return null;
        const p = [x + width * random(), y + height * random()];
        if (places.every(q => distance(p, q) > apart)) places.push(p);
    }
    const weight = [0, ...Array.from({ length: count }, () => integer(random, 1, 9))], capacity = Math.ceil(sum(weight) / (2.6 + random()));
    if (Math.max(...weight) > capacity) return null; // One visit must cover a customer's entire demand.
    return { places, demand: weight, capacity, D: places.map(p => places.map(q => distance(p, q))) };
}

const membersOf = (set, count) => Array.from({ length: count }, (_, i) => i + 1).filter(i => set >> (i - 1) & 1);
const field = { x: 30, y: 28, width: 272, height: 186 };

function poseSeparation(random) {
    const count = 13, problem = placeCustomers(random, count, field);
    if (!problem) return null;
    const { demand, capacity, D } = problem, relaxed = routingRelaxation(D, demand, capacity), rounds = [];
    relaxed.cut((1 << count) - 1);
    let plan = relaxed.solve();
    for (let k = 0; plan && k < 40; k++) { // first connect every group to the depot; the network looks for groups that need more trucks
        const missing = violations(relaxed.edges, plan.x, demand, capacity);
        let worst = 0;
        missing.forEach((v, set) => { if (v > missing[worst] + 1e-9 && vehiclesFor(set, demand, capacity) === 1) worst = set; });
        if (missing[worst] < 1e-3) break;
        relaxed.cut(worst);
        plan = relaxed.solve();
    }
    while (plan && rounds.length < 10) {
        const missing = violations(relaxed.edges, plan.x, demand, capacity), link = demand.map(() => demand.map(() => 0));
        relaxed.edges.forEach(([i, j], e) => { link[i][j] = link[j][i] = plan.x[e]; });
        const merges = coarsen(demand.map(d => d / capacity), link);
        const sets = [...new Set(merges.flatMap(({ sets, merged }) => [...sets, merged]))].filter(set => missing[set] > 0.02).sort((a, b) => missing[b] - missing[a]).slice(0, 3);
        rounds.push({ ...plan, merges, sets, missing: missing[sets[0]] });
        if (!sets.length) {
            // The network can miss a group. Check all subsets before calling a whole plan optimal.
            if (missing.some(v => v > 1e-6)) return null;
            break;
        }
        if (rounds.length === 1) { // the first group is shown in detail
            const size = membersOf(sets[0], count).length;
            if (size < 3 || size > 9 || missing[sets[0]] < 0.3) return null;
        }
        sets.forEach(relaxed.cut);
        plan = relaxed.solve();
    }
    const last = rounds.at(-1);
    if (!plan || last.sets.length || rounds.length < 5 || last.x.some(v => Math.abs(v - Math.round(v)) > 1e-6)) return null;
    if (last.value - rounds[0].value < 0.04 * last.value) return null;
    return { ...problem, count, rounds, edges: relaxed.edges };
}

function separateRoutes(random) {
    const problem = poseSeparation(random);
    if (!problem) return null;
    const { places, demand, capacity, D, count, rounds, edges } = problem;
    const size = i => 3.6 + 0.42 * demand[i], chart = { left: 352, right: 458, top: 44, bottom: 214 };
    const optimum = rounds.at(-1).value, floor = rounds[0].value - 0.15 * (optimum - rounds[0].value);
    const level = value => chart.bottom - (chart.bottom - chart.top) * (value - floor) / (optimum - floor);
    const along = r => chart.left + (chart.right - chart.left) * r / (rounds.length - 1);
    const slow = 5.2, fast = Math.min(1.2, 6 / (rounds.length - 2)), start = r => 0.5 + (r ? slow + fast * (r - 1) : 0), solved = start(rounds.length - 1);

    /** A band around a group of customers, along the shortest links between them. */
    const region = (set, color, width, opacity) => {
        const [first, ...rest] = membersOf(set, count), joined = [first], links = [[first, first]];
        while (rest.length) {
            const [, i, j] = joined.flatMap(i => rest.map(j => [D[i][j], i, j])).reduce((a, b) => (b[0] < a[0] ? b : a));
            links.push([i, j]);
            joined.push(...rest.splice(rest.indexOf(j), 1));
        }
        return stroke(links.map(link => through(link.map(i => places[i]))).join(''), color, width, { opacity });
    };
    const ring = (set, opacity) => element('g', { opacity }, region(set, GOLD, 30, 1) + region(set, BLUE, 25.5, 1) + region(set, GOLD, 25.5, 0.28));
    // A route with just one customer uses the same road in both directions.
    const road = (i, j, trips) => {
        const a = places[i], b = places[j];
        if (trips <= 1.02) return through([a, b]);
        const offset = 2.8 * (trips - 1) / D[i][j];
        return [-offset, offset].map(s => through([a, b].map(([x, y]) => [x + s * (a[1] - b[1]), y + s * (b[0] - a[0])]))).join('');
    };
    const drive = x => edges.map(([i, j], e) => (x[e] < 0.02 ? '' : stroke(road(i, j, x[e]), WHITE, 0.8 + 2 * Math.min(1, x[e]), {
        opacity: 0.35 + 0.65 * Math.min(1, x[e]), ...(Math.abs(x[e] - Math.round(x[e])) > 0.02 ? { 'stroke-dasharray': '4 4' } : {})
    }))).join('');
    const { merges, sets: [found] } = rounds[0], until = merges.findIndex(({ sets, merged }) => merged === found || sets.includes(found)) + 1;
    const required = vehiclesFor(found, demand, capacity), visits = Number((required - rounds[0].missing / 2).toFixed(1));

    return {
        alt: 'Larger circles need more goods. The square is the depot. Dashed lines show fractional trips in a relaxed model. A graph neural network groups customers to find where more capacity is needed. Each round updates the lower bound on distance. The final routes meet that bound. Paired lines show a round trip to one customer.',
        seconds: solved + 0.9,
        backdrop: stroke(`M${chart.left} ${chart.top - 14}V${chart.bottom}H${chart.right}`, MIST, 1.3)
            + stroke(`M${chart.left} ${chart.top}H${chart.right}`, WHITE, 1.5, { 'stroke-dasharray': '2 5' })
            + label([chart.right, chart.top - 9], 'optimum', { 'text-anchor': 'end' }) + label([chart.right, chart.bottom + 18], 'rounds', { 'text-anchor': 'end' }),
        draw(time) {
            const r = clamp(time < start(1) ? 0 : 1 + Math.floor((time - start(1)) / fast), 0, rounds.length - 1), round = rounds[r], whole = r ? fast : slow;
            const begin = start(r), out = [], last = r === rounds.length - 1, next = rounds[Math.min(r + 1, rounds.length - 1)];
            const change = last ? 0 : smooth(time, begin + whole - (r ? 0.45 : 0.6), r ? 0.45 : 0.6), shine = Array(count + 1).fill(0);
            if (!r) {
                // First round in detail: chances, merges, and the group that gets too few trucks.
                const looked = eased(time, begin, 0.5), merged = clamp((time - begin - 0.7) / (1.9 / until), 0, until), whole = Math.floor(merged);
                const groups = new Map();
                merges.slice(0, whole + 1).forEach(({ sets, merged: set }, k) => {
                    if (k >= until) return;
                    sets.forEach(part => groups.delete(part));
                    groups.set(set, k < whole ? 1 : merged - whole);
                });
                const chances = merges[Math.min(whole, until - 1)];
                chances.nodes.forEach((set, k) => membersOf(set, count).forEach(i => { shine[i] = looked * chances.chances[k]; }));
                const highlight = eased(time, begin + 2.7, 0.35);
                groups.forEach((opacity, set) => { if (set !== found || !highlight) out.push(region(set, WHITE, 24, 0.2 * opacity * (1 - change) * (1 - highlight * 0.6))); });
                if (highlight) out.push(ring(found, highlight * (1 - change)));
            } else if (!last) {
                const shown = eased(time, begin, 0.2) * (1 - change);
                round.sets.forEach(set => out.push(ring(set, shown)));
            }
            out.push(drive(round.x.map((v, e) => v + change * (next.x[e] - v))));
            const done = last ? eased(time, solved, 0.6) : 0;
            if (done) {
                edges.forEach(([i, j], e) => { if (round.x[e] > 0.5) out.push(stroke(road(i, j, round.x[e]), GOLD, 3.6, { opacity: done })); });
            }
            for (let i = 1; i <= count; i++) {
                out.push(dot(places[i], size(i), BLUE, { stroke: WHITE, 'stroke-width': 1.8 }));
                if (shine[i] || done) out.push(dot(places[i], size(i) - 0.6, GOLD, { opacity: done || shine[i] * (r ? 0 : 1 - change) }));
            }
            out.push(square(places[0], 7));
            const curve = rounds.slice(0, r + 1).map(({ value }, k) => [along(k), level(value)]), tip = [along(r + change), level(round.value + change * (next.value - round.value))];
            if (change) curve.push(tip);
            out.push(stroke(through(curve), GOLD, 3), dot(tip, 4.5, GOLD));
            return out.join('');
        },
        caption(time) {
            if (time < start(0) + 2.7) return 'A graph neural network groups customers to find delivery shortfalls.';
            if (time < start(1)) {
                if (!Number.isInteger(visits)) return `The model counts ${visits} trips. Real trucks need at least ${required} trips.`;
                return `This group needs at least ${required} trips. The plan provides ${visits || 'none'}.`;
            }
            if (time < solved) return `Round ${2 + Math.floor((time - start(1)) / fast)} adds cuts and updates the lower bound on distance.`;
            return `After ${rounds.length - 1} rounds, the routes match the bound and are optimal.`;
        }
    };
}

/* ---------------------------------------- ML for mathematical optimization, scene 3: a network that builds routes */

function decodeRoutes(random) {
    const count = 13, tries = 40, problem = placeCustomers(random, count, field);
    if (!problem) return null;
    const { places, demand, capacity, D } = problem, share = demand.map(d => d / capacity);
    const policy = routePolicy(places.map(([x, y]) => [(x - field.x) / field.width, (y - field.y) / field.width]), share);
    const likely = chances => chances.reduce((top, p, i) => (p > chances[top] ? i : top), 0);
    const draw = chances => { let left = random(); const i = chances.findIndex(p => (left -= p) < 0); return i < 0 ? likely(chances) : i; };
    const measure = steps => ({ steps, length: sum(steps.map(({ from, to }) => D[from][to])) });
    const first = measure(buildRoutes(places, share, policy, likely));
    if (first.steps.filter(({ chances }) => Math.max(...chances) < 0.85).length < 3) return null; // too easy to show anything
    const plans = [first, ...Array.from({ length: tries - 1 }, () => measure(buildRoutes(places, share, policy, draw)))];
    const optimum = bestRoutes(D, demand, capacity).total, top = Math.max(...plans.map(({ length }) => length));
    const leaders = plans.map((_, k) => plans.slice(0, k + 1).reduce((a, b) => (b.length < a.length - 1e-9 ? b : a))), best = leaders.at(-1);
    if (first.length < best.length + 0.01 * optimum) return null;

    const size = i => 3.6 + 0.42 * demand[i], chart = { left: 352, right: 458, top: 42, bottom: 206 };
    const spot = k => [chart.left + 6 + (chart.right - chart.left - 8) * k / (tries - 1), chart.top + (chart.bottom - chart.top) * (top - plans[k].length) / (top - optimum)];
    // The first stops are slow enough to follow.
    const lengths = first.steps.map((_, k) => Math.max(0.3, 0.75 - 0.08 * k)), begins = lengths.map((_, k) => 0.4 + sum(lengths.slice(0, k)));
    const built = begins.at(-1) + lengths.at(-1), sampling = built + 0.4, sampled = sampling + 3.2;
    const gap = 100 * (best.length / optimum - 1), above = gap < 0.1 ? 'less than 0.1' : Number(gap.toFixed(1));
    const track = ({ steps }) => through([places[0], ...steps.map(({ to }) => places[to])]);

    return {
        alt: `A neural network first picks the most likely stop each time, then samples ${tries - 1} more plans. The square is the depot. Each dot on the chart shows one plan’s distance. The gold line tracks the shortest plan so far. The dashed line marks the exact optimum.`,
        seconds: sampled + 0.6,
        backdrop: stroke(`M${chart.left} ${chart.top - 22}V${chart.bottom}`, MIST, 1.3)
            + stroke(`M${chart.left} ${chart.bottom}H${chart.right}`, WHITE, 1.5, { 'stroke-dasharray': '2 5' })
            + label([chart.right, chart.top - 10], 'length', { 'text-anchor': 'end' }) + label([chart.right, chart.bottom + 19], 'optimum', { 'text-anchor': 'end' }),
        draw(time) {
            const out = [], served = new Set(), shown = time < sampling ? 0 : clamp(1 + Math.floor((time - sampling) / (3.2 / (tries - 1))), 1, tries - 1);
            const finished = eased(time, sampled, 0.5);
            let truck = null;
            if (time < sampling) {
                const now = begins.findLastIndex(begin => begin <= time), path = [places[0]];
                first.steps.slice(0, now + 1).forEach(({ from, to, chances }, k) => {
                    if (k < now) { path.push(places[to]); served.add(to); return; }
                    const part = (time - begins[k]) / lengths[k], looking = clamp(part / 0.2), gone = smooth(part, 0.45, 0.55);
                    if (gone < 1) {
                        chances.forEach((chance, i) => {
                            if (chance > 0.01) out.push(stroke(through([places[from], places[i]]), WHITE, 1 + 8 * chance, { opacity: (0.25 + 0.45 * chance) * looking * (1 - gone) }));
                        });
                    }
                    path.push(between(places[from], places[to], gone));
                    if (gone > 0.97) served.add(to);
                });
                out.push(stroke(through(path), GOLD, 3.2));
                if (time < built) truck = truckIcon(path.at(-1), now < 0 ? 0 : heading(path.at(-1) === places[0] || distance(path.at(-1), path.at(-2) ?? places[0]) < 0.01 ? [path.at(-1), places[first.steps[Math.max(now, 0)].to]] : path));
            } else {
                if (finished < 1) out.push(stroke(track(plans[shown]), WHITE, 1.4, { opacity: 0.6 * (1 - finished) }));
                out.push(stroke(track(leaders[shown]), GOLD, 3.2));
            }
            for (let i = 1; i <= count; i++) out.push(dot(places[i], size(i), served.has(i) || time >= sampling ? GOLD : BLUE, { stroke: served.has(i) || time >= sampling ? BLUE : WHITE, 'stroke-width': 1.8 }));
            out.push(square(places[0], 7));
            if (time >= built) {
                const dots = plans.slice(0, shown + 1).map((_, k) => dot(spot(k), 2.1, MIST)), stairs = [];
                leaders.slice(0, shown + 1).forEach((plan, k) => {
                    const p = [spot(k)[0], spot(plans.indexOf(plan))[1]];
                    if (stairs.length && stairs.at(-1)[1] !== p[1]) stairs.push([p[0], stairs.at(-1)[1]]);
                    stairs.push(p);
                });
                out.push(dots.join(''), stairs.length > 1 ? stroke(through(stairs), GOLD, 2.6) : '', dot(stairs.at(-1), 4.5, GOLD));
            }
            return out.join('') + (truck ?? '');
        },
        caption(time) {
            if (time < sampling) return 'The network picks the most likely next stop, shown by the widest line.';
            if (time < sampled) return `It samples ${tries - 1} more plans. Gold tracks the shortest so far.`;
            if (Math.abs(best.length - optimum) <= 1e-6) return `The best of ${tries} plans matches the shortest possible distance.`;
            return `The best of ${tries} plans is ${above}% longer than the optimum.`;
        }
    };
}

/* ---------------------------------------- Emerging computing, scene 1: a quantum circuit for maximum cut */

/** A small graph, a QAOA circuit with three layers for it, and the state after each layer. */
function poseCut(random) {
    const qubits = random() < 0.25 ? 5 : 6, nodes = [...Array(qubits).keys()], links = shuffled(pairs(qubits - 1), random).slice(0, qubits + integer(random, 0, 1));
    if (blocksOf(links.map(link => nodes.map(i => (link.includes(i) ? 1 : 0))), []).length !== 1) return null; // in one piece
    // Of a few ways to name the nodes, the one with the shortest gates. Trying more of them would always lead to the same few circuits.
    const reach = names => sum(links.map(([i, j]) => Math.abs(names[i] - names[j])));
    const names = Array.from({ length: 4 }, () => shuffled(nodes, random)).reduce((a, b) => (reach(b) < reach(a) ? b : a));
    const edges = links.map(link => link.map(i => names[i]).sort((a, b) => a - b)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const sizes = allCuts(edges, qubits), most = Math.max(...sizes);
    if (most === edges.length) return null;
    const layers = tuneQaoa(sizes, 3)[2], states = [1, 2, 3].map(l => qaoa(sizes, layers.slice(0, l)));
    // Count the equally likely assignments exactly, including ties at half a percent.
    const optimal = sizes.flatMap((size, s) => size === most ? [s] : []);
    const best = [optimal.length / sizes.length, ...states.map(chances => sum(optimal.map(s => chances[s])))];
    if (best[0] > 0.26 || best[3] < 0.65 || best.some((chance, l) => l && chance < best[l - 1] + 0.05)) return null;
    const likely = states.at(-1).reduce((top, p, s, all) => (p > all[top] + 1e-9 ? s : top), 0), side = nodes.filter(i => likely >> i & 1).length;
    return sizes[likely] === most && side > 1 && side < qubits - 1 ? { qubits, edges, sizes, most, layers, best, likely } : null;
}

function sampleCuts(random) {
    const problem = poseCut(random);
    if (!problem) return null;
    const { qubits, edges, sizes, most, layers, best, likely } = problem, nodes = [...Array(qubits).keys()], name = i => 'ABCDEF'[i];

    // The circuit: a wire for every node, and a gate for every edge in the part that is repeated.
    const wire = i => 106 + (qubits === 5 ? 36 : 30) * (i - (qubits - 1) / 2), at = { start: 25, h: 43, left: 61, mixer: 262, right: 280, meter: 302, bit: 329 };
    const pitch = (at.mixer - 36 - at.left - 9) / (edges.length - 1), column = e => at.left + 9 + pitch * e; // leaves room for a name after every gate
    const box = (x, y, glow, body) => element('rect', { x: x - 10, y: y - 10, width: 20, height: 20, rx: 2, fill: BLUE, stroke: WHITE, 'stroke-width': 1.5 })
        + (glow ? element('rect', { x: x - 10, y: y - 10, width: 20, height: 20, rx: 2, fill: WHITE, opacity: 0.5 * glow }) : '') + body;
    const letter = (x, y, text) => element('text', { x, y: y + 4.7, fill: WHITE, 'text-anchor': 'middle', class: 'sector-gate' }, text);
    const hadamard = (i, glow) => box(at.h, wire(i), glow, letter(at.h, wire(i), 'H'));
    const mixer = (i, glow) => box(at.mixer, wire(i), glow, letter(at.mixer, wire(i), 'R<tspan font-size="70%" dy="2">x</tspan>'));
    const meter = (i, glow) => box(at.meter, wire(i), glow, stroke(`M${at.meter - 6} ${wire(i) + 4.5}a6 6 0 0 1 12 0M${at.meter} ${wire(i) + 4.5}l5 -8.5`, WHITE, 1.4));
    const turn = (e, glow) => {
        const [i, j] = edges[e], x = column(e), r = 3.4 + 1.6 * glow, middle = (wire(i) + wire(j)) / 2 - ((j - i) % 2 ? 0 : (wire(1) - wire(0)) / 2); // the name stands between two wires
        return stroke(`M${short(x)} ${wire(i)}V${wire(j)}`, WHITE, 1.8 + 1.8 * glow) + dot([x, wire(i)], r, WHITE) + dot([x, wire(j)], r, WHITE)
            + element('text', { x: x + 4, y: middle + 4.5, fill: WHITE, class: 'sector-gate' }, 'ZZ');
    };

    const ring = nodes.map(i => [408 + 43 * Math.cos(2 * Math.PI * (i / qubits - 0.25)), 62 + 43 * Math.sin(2 * Math.PI * (i / qubits - 0.25))]);
    const chart = { left: 350, right: 468, bottom: 198, height: 54 }, pace = (chart.right - chart.left) / (most + 1);
    const success = Math.round(100 * best[3]), baseline = Math.round(100 * best[0]);

    // The signal passes the repeated part three times, gates for edges first, and then goes on to the meters.
    const begin = 0.9, entering = 0.5, gates = 1.15, mixing = 0.65, back = 0.15, round = gates + mixing + back;
    const layerAt = l => begin + entering + round * l, leaving = layerAt(3), measured = leaving + 0.4;
    const signal = time => {
        if (time < begin || time >= measured) return null;
        if (time < layerAt(0)) return { x: at.start + (at.left - at.start) * (time - begin) / entering, light: 1 };
        if (time >= leaving) return { x: at.right + (at.meter - at.right) * (time - leaving) / (measured - leaving), light: 1 };
        const clock = (time - layerAt(0)) % round, edge = at.mixer - 16;
        return { x: clock < gates ? at.left + (edge - at.left) * clock / gates : edge + (at.right - edge) * steady(clock, gates, mixing), light: 1 - steady(clock, gates + mixing, back) };
    };

    return {
        alt: `QAOA simulation on a graph with ${qubits} nodes. Each of three layers uses different angles for ZZ rotations on edges and X rotations on nodes. The graph shows one maximum cut. The gold bar combines all outcomes cutting ${most} of ${edges.length} edges, with a total probability of ${success}%.`,
        seconds: measured + 0.8,
        backdrop: stroke(nodes.map(i => `M${at.start} ${wire(i)}H${at.meter}`).join(''), MIST, 1.3)
            + stroke(nodes.map(i => `M${at.meter + 10} ${wire(i) - 1.6}h8m-8 3.2h8`).join(''), MIST, 1) // two lines: a classical bit
            + element('rect', { x: at.left, y: 14, width: at.right - at.left, height: 184, rx: 6, fill: 'none', stroke: MIST, 'stroke-width': 1.2, 'stroke-dasharray': '4 4' })
            + label([148, 221], '3 layers with different angles')
            + nodes.map(i => label([13, wire(i) + 5.3], name(i)) + hadamard(i, 0) + mixer(i, 0) + meter(i, 0)).join('') + edges.map((_, e) => turn(e, 0)).join('')
            + stroke(`M${chart.left} ${chart.bottom}H${chart.right}`, MIST, 1.3)
            + stroke(`M${chart.left} ${chart.bottom - chart.height}H${chart.right}`, MIST, 1, { 'stroke-dasharray': '2 4' })
            + label([chart.left, chart.bottom - chart.height - 7], 'chance', { 'text-anchor': 'start' }) + label([(chart.left + chart.right) / 2, chart.bottom + 36], 'edges cut')
            + Array.from({ length: most + 1 }, (_, size) => label([chart.left + pace * (size + 0.5), chart.bottom + 17], String(size), size === most ? { fill: GOLD } : {})).join(''),
        draw(time) {
            const out = [], now = signal(time), glow = (x, reach) => (now ? now.light * clamp(1.15 - Math.abs(now.x - x) / reach) : 0);
            if (now) {
                const tail = Math.max(now.x - 18, now.x < at.left ? at.start : now.x < at.right ? at.left : at.right);
                out.push(stroke(nodes.map(i => `M${short(tail)} ${wire(i)}H${short(now.x)}`).join(''), WHITE, 3, { opacity: now.light }));
            }
            for (const [x, gate] of [[at.h, hadamard], [at.mixer, mixer], [at.meter, meter]]) {
                const lit = glow(x, 18);
                if (lit) out.push(...nodes.map(i => gate(i, lit)));
            }
            edges.forEach((_, e) => { const lit = glow(column(e), pitch / 2 + 2); if (lit) out.push(turn(e, lit)); });

            // The graph: a gate and its edge light up together. In the end, the most likely cut.
            const found = eased(time, measured, 0.5), side = i => likely >> i & 1, touched = glow(at.mixer, 18);
            edges.forEach(([i, j], e) => {
                const line = through([ring[i], ring[j]]);
                out.push(stroke(line, WHITE, 1.6 + 2.4 * glow(column(e), pitch / 2 + 2)));
                if (found && side(i) !== side(j)) out.push(stroke(line, GOLD, 3.4, { opacity: found }));
            });
            ring.forEach((p, i) => {
                out.push(dot(p, 12, BLUE, { stroke: WHITE, 'stroke-width': 2 + 1.6 * touched }));
                if (found && side(i)) out.push(dot(p, 13, GOLD, { opacity: found }));
                out.push(label([p[0], p[1] + 5.3], name(i), found > 0.5 && side(i) ? { fill: BLUE } : {}));
                if (found) out.push(label([at.bit, wire(i) + 5.3], String(side(i)), { opacity: found, ...(side(i) ? { fill: GOLD } : {}) }));
            });

            // The state at this moment. Gates for edges only turn phases, so the chances change when the Rx gates act.
            const acted = layers.map(([gamma, beta], l) => [gamma * steady(time, layerAt(l), gates), beta * smooth(time, layerAt(l) + gates, mixing)]);
            const heights = Array(most + 1).fill(0);
            qaoa(sizes, acted).forEach((chance, s) => { heights[sizes[s]] += chance; });
            heights.forEach((chance, size) => {
                const high = chart.height * chance;
                out.push(element('rect', { x: chart.left + pace * size + 2, y: chart.bottom - high, width: pace - 4, height: high, fill: size === most ? GOLD : WHITE, opacity: eased(time, begin + entering / 2, 0.25) }));
            });
            if (found) out.push(label([308, 221], 'one cut', { class: 'sector-gate', opacity: found }));
            const percent = time <= layerAt(0) + gates ? baseline : Math.round(100 * heights[most]);
            if (time >= layerAt(0)) out.push(label([chart.right - 2, chart.bottom - chart.height - 7],
                `${percent}%`, { 'text-anchor': 'end', fill: GOLD }));
            return out.join('');
        },
        caption(time) {
            if (time < layerAt(0)) return 'QAOA splits a graph in two, to cut as many edges as it can.';
            if (time < measured) return `Layer ${Math.min(3, Math.floor((time - layerAt(0)) / round) + 1)} of 3: ZZ for each edge, then Rx for each node.`;
            return `The chance of a maximum cut is ${success}% with QAOA vs. ${baseline}% at random.`;
        }
    };
}

/* ---------------------------------------- Emerging computing, scene 2: parallel updates in a transportation LP */

/** A few hills, as shares that add up to 1. */
function hills(random, count) {
    const list = Array.from({ length: integer(random, 2, 3) }, () => [random(), 0.05 + 0.1 * random(), 0.4 + random()]);
    const heights = Array.from({ length: count }, (_, i) => 0.08 + sum(list.map(([at, width, high]) => high * Math.exp(-((((i + 0.5) / count - at) / width) ** 2) / 2))));
    return heights.map(v => v / sum(heights));
}

const table = { left: 56, top: 55, cell: 7.5, rows: 18, columns: 30 };

function moveSupply(random) {
    const { rows: m, columns: n, cell } = table, supply = hills(random, m), demand = hills(random, n);
    const cost = supply.map((_, i) => demand.map((_, j) => ((i + 0.5) / m - (j + 0.5) / n) ** 2));
    const curves = [[], []], snapshots = [], tolerance = 1e-4, every = 5;
    transportByPdhg({ cost, supply, demand }, { restart: true, tolerance, every }, (k, plan, error, restarted) => {
        curves[0].push([k, error, restarted]);
        // The solver reuses its buffers. Copy a plan at the actual checkpoint, including the last one.
        if (!snapshots.length || restarted || error <= tolerance || k > 1.035 * snapshots.at(-1).k + 2) {
            snapshots.push({ k, plan: Float32Array.from(plan) });
        }
    });
    const steps = curves[0].at(-1)[0];
    if (steps < 500 || steps > 2600) return null;
    transportByPdhg({ cost, supply, demand }, { restart: false, tolerance, every, most: 12000 }, (k, plan, error) => { curves[1].push([k, error]); });
    const plain = curves[1].at(-1)[0];
    if (plain < 1.3 * steps || plain >= 12000) return null;

    // Leave room below the target for the first observed error that meets it.
    const chart = { left: 334, right: 464, top: 40, bottom: 183 };
    const logError = error => Math.log10(Math.max(error, Number.EPSILON));
    const minLog = Math.min(...curves.map(curve => logError(curve.at(-1)[1])));
    const x = k => chart.left + (chart.right - chart.left) * k / plain;
    const y = error => chart.top + (chart.bottom - chart.top) * logError(error) / minLog;
    // Thin dense lines but always keep restarts and the exact endpoint of the current frame.
    const lines = curves.map(curve => curve.map(([k, error, restarted]) => [x(k), y(error), restarted]));
    function plot(line, k, color) {
        const points = [], marks = [], end = Math.min(k / every, line.length);
        for (let i = 0; i < end; i++) {
            const [px, py, restarted] = line[i];
            if (restarted || !i || i === end - 1 || px - points.at(-1)[0] > 0.8) points.push([px, py]);
            if (restarted) marks.push(dot([px, py], 3, GOLD, { stroke: BLUE, 'stroke-width': 0.9 }));
        }
        if (!end) return '';
        if (end === line.length) {
            const [px, py] = points.at(-1);
            marks.push(element('rect', { x: px - 3, y: py - 3, width: 6, height: 6, fill: color }));
        }
        return stroke(through(points), color, color === GOLD ? 2.4 : 1.6) + marks.join('');
    }
    const peak = [...snapshots.at(-1).plan].sort((a, b) => b - a)[Math.floor(0.03 * m * n)], right = table.left + cell * n, bottom = table.top + cell * m;
    const bars = supply.map((v, i) => { const long = 24 * v / Math.max(...supply); return [table.left - 5 - long, table.top + cell * i + 0.7, long, cell - 1.4]; })
        .concat(demand.map((v, j) => { const long = 24 * v / Math.max(...demand); return [table.left + cell * j + 0.7, table.top - 5 - long, cell - 1.4, long]; }));
    // Entries with about the same value share one path, and every snapshot is drawn only once.
    const pictures = [];
    const picture = s => (pictures[s] ??= (() => {
        const groups = Array.from({ length: 10 }, () => []);
        snapshots[s].plan.forEach((v, e) => {
            const shade = Math.min(9, Math.floor(10 * Math.sqrt(v / peak)));
            if (shade > 0) groups[shade].push([table.left + cell * (e % n) + 0.5, table.top + cell * Math.floor(e / n) + 0.5]);
        });
        return groups.map((list, shade) => (list.length ? element('path', { d: boxes(list, cell - 1), fill: GOLD, opacity: (shade + 1) / 10 }) : '')).join('');
    })());
    const converged = 7.6, finished = 9.8, number = v => v.toLocaleString('en-US');
    // Both traces advance with the displayed plan. Only the standard run continues after that plan converges.
    function frameAt(time) {
        if (time >= converged) {
            const part = smooth(time, converged, finished - converged);
            return { s: snapshots.length - 1, k: steps + every * Math.floor(part * ((plain - steps) / every)) };
        }
        const t = steady(time, 0.3, converged - 0.3), limit = (8 * (steps / 8) ** t + steps * t ** 2.4) / 2;
        const s = snapshots.findLastIndex(shot => shot.k <= limit);
        return { s, k: snapshots[s]?.k ?? 0 };
    }

    return {
        alt: `Simulated shipments from supply on the left to demand at the top. Brighter cells mean larger shipments. Both PDHG runs target an error of 0.0001. Standard PDHG takes ${number(plain)} steps. Restarted PDHG, with averaging and step size balancing, takes ${number(steps)} in this example. Gold dots mark restarts.`,
        seconds: finished + 0.4,
        backdrop: element('path', { d: bars.map(([x, y, w, h]) => `M${short(x)} ${short(y)}h${short(w)}v${short(h)}h${short(-w)}z`).join(''), fill: WHITE })
            + element('rect', { x: table.left - 1.5, y: table.top - 1.5, width: right - table.left + 3, height: bottom - table.top + 3, fill: WHITE, 'fill-opacity': 0.08, stroke: MIST, 'stroke-width': 1 })
            + label([(table.left + right) / 2, 20], 'demand') + label([0, 0], 'supply', { transform: `translate(21 ${short((table.top + bottom) / 2)}) rotate(-90)` })
            + label([399, 20], 'error (log scale)') + label([chart.left, 204], '0') + label([380, 204], 'steps')
            + label([chart.right + 4, 204], number(plain), { 'text-anchor': 'end' })
            + stroke(`M${chart.left} ${chart.top}V${chart.bottom}`, MIST, 1.3)
            + [[1, '1'], [0.01, '10⁻²'], [tolerance, '10⁻⁴']].map(([value, text]) =>
                label([chart.left - 7, y(value) + 5], text, { 'text-anchor': 'end' })
                + stroke(`M${chart.left} ${short(y(value))}H${chart.right}`, MIST, 1, value === tolerance ? { 'stroke-dasharray': '4 4' } : { opacity: 0.35 })).join('')
            + stroke('M18 223h19', WHITE, 1.6) + label([44, 228], 'Standard PDHG', { 'text-anchor': 'start' })
            + stroke('M196 223h19', GOLD, 2.4) + label([222, 228], 'Restarted PDHG', { 'text-anchor': 'start' })
            + dot([382, 223], 3.5, GOLD) + label([392, 228], 'Restart', { 'text-anchor': 'start' }),
        draw(time) {
            const { s, k } = frameAt(time);
            return (s < 0 ? '' : picture(s)) + plot(lines[1], k, WHITE) + plot(lines[0], k, GOLD);
        },
        caption(time) {
            if (time < 2) return 'PDHG plans shipments. Brighter cells mean larger shipments.';
            if (time < 4.5) return `A GPU can update all ${m * n} shipment quantities in parallel.`;
            if (time < converged) return `Step ${number(frameAt(time).k)}. Gold dots mark restarts.`;
            if (time < finished) return 'Restarted PDHG reached the target. Standard PDHG continues.';
            return `Restarted PDHG took ${number(steps)} steps vs. ${number(plain)} for standard PDHG.`;
        }
    };
}

/* ---------------------------------------- Emerging computing, scene 3: quantum circuits from decision diagrams */

const operations = [(a, b) => a & b, (a, b) => a | b, (a, b) => a ^ b];

/** A function of four variables, and orders of them that make its diagram and circuit smaller and smaller. */
function poseFunction(random) {
    const count = 4, [a, b, c, d] = shuffled([0, 1, 2, 3], random), [p, q, r] = Array.from({ length: 3 }, () => pick(random, operations));
    const bits = Array.from({ length: 1 << count }, () => (random() < 0.5 ? 1 : 0)), formula = x => r(p(x[a], x[b]), q(x[c], x[d]));
    const table = truthTable(random() < 0.5 ? formula : x => bits[x[0] + 2 * x[1] + 4 * x[2] + 8 * x[3]], count);
    const steps = reorder(table, shuffled([0, 1, 2, 3], random)), { gates, lines, cost } = steps[0].circuit, last = steps.at(-1);
    if (steps.length < 2 || steps.length > 3 || gates.length < 10 || gates.length > 15 || lines.length > 9) return null;
    if (last.circuit.cost > 0.66 * cost || last.diagram.nodes.length < 5) return null;
    const sizes = steps.map(({ diagram, circuit }) => [diagram.nodes.length, circuit.gates.length]);
    return sizes.every(([nodes, count], k) => !k || (nodes < sizes[k - 1][0] && count < sizes[k - 1][1])) ? { steps } : null;
}

function shrinkCircuit(random) {
    const problem = poseFunction(random);
    if (!problem) return null;
    const { steps } = problem, levelAt = k => 22 + 41 * k, frame = { left: 68, right: 212 }, ends = [[110, levelAt(4)], [170, levelAt(4)]];
    const dash = { 'stroke-dasharray': '3 3.5' };

    // Places of the nodes: one level for each variable, parents above the middle of their children.
    const layouts = steps.map(({ order, diagram: { nodes, one } }) => {
        const at = new Map([[0n, ends[0]], [one, ends[1]]]), rank = new Map([[0n, 0.3], [one, 0.7]]), levels = order.map((_, k) => nodes.filter(node => node.level === k));
        const parents = new Map(nodes.map(({ f }) => [f, nodes.filter(other => other.high === f || other.low === f)]));
        for (let sweep = 0; sweep < 6; sweep++) {
            for (const level of [...levels].reverse()) {
                const wish = level.map(({ f, high, low }) => {
                    const above = sweep ? parents.get(f) : [];
                    return [(rank.get(high) + rank.get(low)) / 2 + (above.length ? sum(above.map(parent => rank.get(parent.f))) / above.length : 0.5), f];
                });
                wish.sort((a, b) => a[0] - b[0]).forEach(([, f], k) => rank.set(f, (k + 0.5) / level.length));
            }
        }
        const gap = Math.min(52, (frame.right - frame.left) / Math.max(1, ...levels.map(level => level.length - 1)));
        levels.forEach((level, k) => level.forEach(({ f }) => at.set(f, [(frame.left + frame.right) / 2 + gap * (rank.get(f) - 0.5) * level.length, levelAt(k)])));
        return at;
    });

    // Route a branch through a free gap at each skipped level. Vertical tangents keep
    // the curve clear of the nodes immediately above and below each gap.
    const branches = steps.map(({ diagram: { nodes } }, k) => {
        const at = layouts[k];
        function branch({ f, level }, child, low) {
            const [x0, y0] = at.get(f), [x1, y1] = at.get(child), side = low ? -3 : 3;
            let x = x0 + side, y = y0, path = `M${short(x)} ${y}`;
            for (let i = level + 1; levelAt(i) <= y1; i++) {
                const row = levelAt(i), target = x0 + side + (x1 - x0) * (row - y0) / (y1 - y0);
                let next = target;
                if (row < y1) {
                    for (const node of nodes) {
                        if (node.level !== i) continue;
                        const cx = at.get(node.f)[0];
                        if (Math.abs(next - cx) < 20) next = cx + (target < cx ? -20 : 20);
                    }
                }
                const middle = (y + row) / 2;
                path += `C${short(x)} ${middle} ${short(next)} ${middle} ${short(next)} ${row}`;
                x = next;
                y = row;
            }
            return stroke(path, MIST, 1.5, low ? dash : {});
        }
        return nodes.map(node => branch(node, node.low, true) + branch(node, node.high, false)).join('');
    });

    // Slide shared nodes unless their paths bring them within a node diameter.
    // In that case fade the old positions out and the new positions in instead.
    const transitions = steps.map((now, k) => {
        const old = steps[Math.max(0, k - 1)], from = layouts[Math.max(0, k - 1)], to = layouts[k];
        const all = new Set([...old.diagram.nodes, ...now.diagram.nodes].map(node => node.f));
        const shared = [...all].filter(f => from.has(f) && to.has(f));
        const slides = new Set(shared.filter(f => !shared.some(g => {
            if (g === f) return false;
            const [x, y] = from.get(f).map((v, i) => v - from.get(g)[i]);
            const dx = to.get(f)[0] - to.get(g)[0] - x, dy = to.get(f)[1] - to.get(g)[1] - y;
            const t = clamp(-(x * dx + y * dy) / (dx * dx + dy * dy || 1));
            return Math.hypot(x + t * dx, y + t * dy) < 19;
        })));
        // Pick just one label to lift out of the column, even for an adjacent swap.
        const variable = now.order.find(v => old.order.filter(x => x !== v).join() === now.order.filter(x => x !== v).join());
        return { old, from, to, all, slides, variable };
    });

    // One scale for all circuits, so that their sizes can be compared.
    const box = { left: 280, right: 448, top: 22 }, across = (box.right - box.left) / Math.max(...steps.map(({ circuit }) => circuit.gates.length)), down = 21.5;
    const drawCircuit = ({ lines, gates, output }, shown, color, opacity) => {
        const end = box.left + across * gates.length + 4, height = i => box.top + down * i, round = 4.8, out = [];
        out.push(stroke(lines.map((_, i) => `M${box.left} ${height(i)}H${short(end)}`).join(''), MIST, 1.2));
        lines.forEach((value, i) => out.push(label([box.left - 13, height(i) + 5.3], value === null ? `x<tspan font-size="75%" dy="3">${i + 1}</tspan>` : String(value), value === null ? {} : { fill: MIST })));
        gates.slice(0, Math.ceil(shown)).forEach(({ controls, target }, g) => {
            const x = box.left + across * (g + 0.5), reach = [...controls.map(height), height(target) - round, height(target) + round];
            out.push(element('g', { opacity: clamp(shown - g) }, dot([x, height(target)], round, BLUE, { stroke: color, 'stroke-width': 1.6 })
                + stroke(`M${short(x)} ${Math.min(...reach)}V${Math.max(...reach)}M${short(x - round)} ${height(target)}h${2 * round}`, color, 1.6) + controls.map(i => dot([x, height(i)], 3, color)).join('')));
        });
        if (shown >= gates.length) out.push(label([end + 9, height(output) + 5.3], 'f', { fill: color }));
        return element('g', { opacity }, out.join(''));
    };
    // First the circuit of the first order; then a variable moves, and the next circuit is built.
    const opening = 0.5, building = 2, resting = 0.7, moving = 0.9, pace = moving + building + resting, finish = steps.length - 1;
    const start = k => (k ? opening + building + resting + pace * (k - 1) + moving : opening), stepAt = time => clamp(Math.floor((time - start(1) + moving) / pace) + 1, 0, finish);
    const costs = steps.map(({ circuit }) => circuit.cost), color = k => (k === finish ? GOLD : WHITE);

    return {
        alt: `A binary decision diagram and its reversible circuit. Dashed branches mean 0 and solid branches mean 1. Reordering the variables preserves the function f and lowers the quantum cost from ${costs[0]} to ${costs.at(-1)} in this example. NOT and CNOT each cost 1 and Toffoli costs 5.`,
        seconds: start(finish) + building + 0.4,
        backdrop: stroke('M80 224h30', MIST, 1.8, dash) + label([123, 229], '0')
            + stroke('M152 224h30', MIST, 1.8) + label([195, 229], '1'),
        draw(time) {
            const k = stepAt(time), now = steps[k], out = [];
            const { old, from, to, all, slides, variable: movingVariable } = transitions[k];
            const shift = k ? steady(time, start(k) - moving, moving) : 1, moved = smooth(shift, 0.2, 0.6);
            const built = steady(time, start(k), building), { gates } = now.circuit, shown = built * gates.length;
            // Fade out the old edges before moving nodes. Intermediate positions are not a valid diagram.
            const leaving = 1 - steady(shift, 0, 0.2), arriving = steady(shift, 0.8, 0.2);
            if (leaving) out.push(element('g', { opacity: leaving }, branches[k - 1]));
            if (arriving) out.push(element('g', { opacity: arriving }, branches[k]));
            // A node is filled while its gates are added, from the bottom of the diagram up. All are
            // emptied when a variable moves. The node of a single variable needs no gates.
            const filled = new Map(), emptied = 1 - eased(time, start(k) - moving, 0.5);
            let first = 0;
            for (const { f } of now.diagram.nodes) {
                const own = gates.filter(({ node }) => node === f).length;
                filled.set(f, built && clamp(own ? (shown - first) / own : shown - first + 0.5));
                first += own;
            }
            for (const f of all) {
                const opacity = slides.has(f) ? 1 : (from.has(f) ? leaving : 0) + (to.has(f) ? arriving : 0);
                if (!opacity) continue;
                const point = slides.has(f) ? between(from.get(f), to.get(f), moved) : (leaving ? from : to).get(f);
                const fill = shift === 1 ? filled.get(f) : emptied;
                out.push(element('g', { opacity }, dot(point, fill > 0 && fill < 1 ? 9.5 : 8, BLUE, { stroke: WHITE, 'stroke-width': 1.8 })
                    + (fill ? dot(point, 8, shift === 1 ? color(k) : WHITE, { opacity: fill }) : '')));
            }
            for (const value of [0, 1]) {
                const [x, y] = ends[value];
                out.push(element('rect', { x: x - 10, y: y - 10, width: 20, height: 20, rx: 2, fill: BLUE, stroke: WHITE, 'stroke-width': 1.6 }), label([x, y + 5.5], String(value)));
            }
            now.order.forEach((variable, level) => {
                const before = old.order.indexOf(variable), jumped = shift < 1 && variable === movingVariable;
                const x = jumped ? 18 + 26 * (1 - leaving - arriving) : 18;
                out.push(label([x, levelAt(before + moved * (level - before)) + 5.3], `x<tspan font-size="75%" dy="3">${variable + 1}</tspan>`, jumped ? { fill: GOLD } : {}));
            });
            out.push(shift === 1 ? drawCircuit(now.circuit, shown, color(k), k ? eased(time, start(k), 0.3) : 1) : drawCircuit(old.circuit, old.circuit.gates.length, WHITE, 1 - arriving));
            const value = shift < 1 ? costs[k - 1] : sum(gates.slice(0, Math.floor(shown + 1e-9)).map(({ controls: { length: n } }) => 2 * n * n - 2 * n + 1));
            if (time > opening) out.push(label([466, 229], `Quantum cost ${value}`, { 'text-anchor': 'end', ...(built === 1 && k === finish ? { fill: GOLD } : {}) }));
            return out.join('');
        },
        caption(time) {
            const k = stepAt(time);
            if (!k) return 'A decision diagram guides the design of a quantum circuit.';
            if (time < start(k)) return 'Reordering the variables changes the circuit.';
            if (time < start(k) + building) return 'Gates with two control dots cost 5 units here. Others cost 1.';
            return `Reordering keeps the same function and cuts cost from ${costs[0]} to ${costs[k]}.`;
        }
    };
}

/* ---------------------------------------- Mobility, scene 1: a truck and a drone in Daejeon */

const roadsOf = ({ stretches }) => stroke(stretches.map(through).join(''), MIST, 1, { opacity: 0.42 });
const pairsOf = list => Array.from({ length: list.length / 2 }, (_, i) => [list[2 * i] / 10, list[2 * i + 1] / 10]);
const nearest = (places, p) => places.reduce((best, q, i) => (distance(p, q) < distance(p, places[best]) ? i : best), 0);

const daejeonRoads = roadNetwork(daejeon);
const daejeonMap = stroke(daejeon.rivers.map(river => through(pairsOf(river))).join(''), RIVER, 7) + roadsOf(daejeonRoads);
const kaist = nearest(daejeonRoads.places, [148, 53]); // 36.372 N, 127.360 E

function deliverInDaejeon(random) {
    const { places } = daejeonRoads, room = places.map((_, i) => i).filter(i => {
        const [x, y] = places[i];
        return x > 22 && x < WIDTH - 22 && y > 20 && y < HEIGHT - 20;
    });
    // Each customer is the most remote of several candidates, which spreads them out.
    const stops = [kaist];
    while (stops.length < 12) {
        const away = i => Math.min(...stops.map(j => distance(places[i], places[j])));
        stops.push(Array.from({ length: 6 }, () => pick(random, room)).reduce((a, b) => (away(b) > away(a) ? b : a)));
    }
    const ways = stops.map(i => shortestPaths(daejeonRoads, i));
    const speed = 2; // drone speed relative to the truck
    const road = ways.map(way => stops.map(j => way.length[j])), air = stops.map(i => stops.map(j => distance(places[i], places[j]) / speed));
    const { legs, time: total } = planTruckAndDrone(road, air, { random });
    const saved = Math.round(100 * (1 - total / shortestTour(road)));
    if (saved < 20 || legs.filter(leg => leg.customer !== null).length < 4) return null;

    for (const leg of legs) {
        leg.road = leg.stops.slice(1).flatMap((j, s) => ways[leg.stops[s]].trace(stops[j]).slice(s ? 1 : 0));
        leg.passed = leg.stops.map((_, s) => sum(leg.stops.slice(1, s + 1).map((j, k) => road[leg.stops[k]][j])));
        leg.flight = leg.customer === null ? null : [leg.stops[0], leg.customer, leg.stops.at(-1)].map(i => places[stops[i]]);
    }
    const seconds = 10, byDrone = new Set(legs.map(leg => leg.customer)), depot = places[kaist];
    const tag = label([depot[0] - 14, depot[1] + 5], 'KAIST', { 'text-anchor': 'end', stroke: BLUE, 'stroke-width': 4, 'paint-order': 'stroke' });
    return {
        alt: `A truck follows roads from KAIST in Daejeon. The dotted lines show a drone flying at twice the truck’s speed to deliver a parcel and rejoin the truck. Together they take ${saved}% less time than the truck alone in this simulation.`,
        seconds,
        backdrop: daejeonMap,
        draw(time) {
            const clock = total * steady(time, 0.3, seconds - 0.3), served = new Set();
            const roads = [], flights = [], vehicles = [];
            for (const leg of legs) {
                if (clock < leg.start) break;
                const spent = clock - leg.start, over = clock >= leg.end, driven = over ? leg.road : along(leg.road, spent);
                roads.push(through(driven));
                leg.stops.forEach((i, s) => { if (over || spent >= leg.passed[s]) served.add(i); });
                let drone = null;
                if (leg.flight) {
                    const flown = over ? leg.flight : along(leg.flight, speed * spent);
                    flights.push(stroke(through(flown), GOLD, 3, { 'stroke-dasharray': '1 7' }));
                    if (flown.length > 2) served.add(leg.customer);
                    drone = flown.at(-1);
                }
                if (!over && clock < total) {
                    vehicles.push(truckIcon(driven.at(-1), heading(driven)));
                    if (drone) vehicles.push(droneIcon(drone));
                }
            }
            const customers = stops.slice(1).map((place, k) => {
                if (!served.has(k + 1)) return ringAt(places[place], 5, WHITE, 2);
                return dot(places[place], byDrone.has(k + 1) ? 7 : 5.5, byDrone.has(k + 1) ? GOLD : WHITE, { stroke: BLUE, 'stroke-width': 1.5 });
            });
            return (roads.length ? stroke(roads.join(''), WHITE, 3) : '') + flights.join('') + customers.join('') + square(depot) + tag + vehicles.join('');
        },
        caption(time) {
            if (time < 3.5) return 'In Daejeon, the drone flies at twice the speed of the truck.';
            if (time < 7) return 'After each delivery, the drone meets the truck at a later stop.';
            return `Adding a drone cuts delivery time in Daejeon by ${saved}%.`;
        }
    };
}

/* ---------------------------------------- Mobility, scene 2: a factory and its robots */

const shop = { x: 22, y: 10, cell: 22 }, gantt = { left: 234, right: 460, top: 22, row: 41, bar: 26 };
const onFloor = v => [shop.x + shop.cell * (v % floor.columns + 0.5), shop.y + shop.cell * (Math.floor(v / floor.columns) + 0.5)];
/** The top left corner of a machine slot, whose dock is at the bottom left. */
const block = slot => onFloor(floor.slots[slot]).map((v, i) => v - shop.cell * (i ? 1.5 : 0.5));
const machineAt = ([x, y], more) => element('rect', { x: x + 2, y: y + 2, width: 2 * shop.cell - 4, height: 2 * shop.cell - 4, rx: 3, ...more });
const floorPlan = element('path', { d: boxes(floor.aisle.flatMap((open, v) => (open ? [onFloor(v).map(c => c - 1)] : [])), 2), fill: MIST, opacity: 0.6 })
    + floor.slots.map((_, slot) => machineAt(block(slot), { fill: 'none', stroke: MIST, 'stroke-dasharray': '2 4', opacity: 0.7 })).join('')
    + floor.stock.map(onFloor).map(([x, y]) => element('rect', { x: x - 10, y: y - 10, width: 20, height: 20, rx: 2, fill: WHITE, opacity: 0.18 })).join('');
/** A load with the number of its job. */
const crate = ([x, y], text) => element('rect', { x: x - 6.5, y: y - 6.5, width: 13, height: 13, rx: 1.5, fill: WHITE, stroke: BLUE, 'stroke-width': 1 })
    + element('text', { x, y: y + 4, fill: BLUE, 'text-anchor': 'middle', style: "font:700 11px 'Lato',sans-serif" }, text);

function runWorkshop(random) {
    const jobs = Array.from({ length: integer(random, 4, 5) }, () =>
        shuffled([0, 1, 2, 3, 4], random).slice(0, 3).map(machine => ({ machine, time: integer(random, 6, 11) })));
    if (new Set(jobs.flat().map(({ machine }) => machine)).size < 5) return null;
    const layouts = improveLayout(jobs, shuffled([0, 1, 2, 3, 4, 5], random).slice(0, 5)), layout = layouts.at(-1);
    if (layouts.length < 3 || layouts.length > 4) return null;
    const before = runFactory(jobs, layouts[0], { random }), plan = runFactory(jobs, layout, { random });
    if (!before || !plan || plan.finish > 80 || plan.finish > 0.95 * before.finish) return null;
    const less = 100 * (before.loadedDistance - plan.loadedDistance) / before.loadedDistance;
    const sooner = 100 * (before.finish - plan.finish) / before.finish;
    if (less < 15) return null;

    const { operations, robots, finish } = plan, names = 'ABCDE';
    const trading = 0.85, opened = 0.6 + trading * (layouts.length - 1) + 0.3, running = 8.2;
    const across = t => gantt.left + (gantt.right - gantt.left) * t / finish, row = m => gantt.top + gantt.row * m;
    const stock = j => { const [x, y] = onFloor(floor.stock[j % 2]); return [x - 3 + 3 * (j >> 1), y + 2 - 3 * (j >> 1)]; };
    const tracks = robots.map(({ way }, r) => way.map(v => onFloor(v).map(c => c + 2.6 * (r - 1.5)))); // side by side in the aisles

    return {
        alt: `Five machines change places. Four robots carry numbered jobs between them. Each bar shows when one machine works on a job. With the new layout and schedule, loaded robots travel ${plan.loadedDistance} grid steps instead of ${before.loadedDistance}. The last job finishes at time ${finish} instead of ${before.finish}.`,
        seconds: opened + running,
        backdrop: floorPlan + names.split('').map((name, m) => label([gantt.left - 14, row(m) + gantt.bar / 2 + 5.5], name)
            + stroke(`M${gantt.left} ${row(m) + gantt.bar + 5}H${gantt.right}`, MIST, 0.8, { opacity: 0.5 })).join(''),
        draw(time) {
            const clock = finish * steady(time, opened, running), step = Math.min(Math.floor(clock), finish), part = clock - step;
            const trade = clamp(Math.floor((time - 0.6) / trading), 0, layouts.length - 2), moved = smooth(time, 0.6 + trading * trade, trading - 0.15);
            const corner = m => between(block(layouts[trade][m]), block(layouts[trade + 1][m]), moved);
            const out = [], flow = 1 - steady(time, opened - 0.3, 0.3);
            const busy = new Set(operations.filter(({ start, end }) => start <= clock && clock < end && time > opened).map(({ machine }) => machine));
            if (time > opened) {
                for (const track of tracks) out.push(stroke(through([...track.slice(0, step + 1), between(track[step], track[step + 1], part)]), GOLD, 1.2, { opacity: 0.55 }));
            }
            for (let m = 0; m < 5; m++) {
                const p = corner(m), color = busy.has(m) ? GOLD : WHITE;
                out.push(machineAt(p, { fill: BLUE })
                    + machineAt(p, { fill: color, 'fill-opacity': busy.has(m) ? 0.45 : 0.2, stroke: color, 'stroke-width': 1.5 })
                    + label([p[0] + 30, p[1] + 19], names[m]));
            }
            if (flow) {
                const middle = m => corner(m).map(v => v + shop.cell);
                out.push(jobs.map((job, j) => stroke(through([onFloor(floor.stock[j % 2]), ...job.map(({ machine }) => middle(machine))]), GOLD, 2, { opacity: 0.8 * flow })).join(''));
            }
            // Where every job is: in stock, on a robot, or at a machine.
            const riding = new Map(), shelves = new Map();
            robots.forEach(({ loads }, r) => loads.forEach(({ job, start, end }) => { if (start <= clock && clock < end) riding.set(r, job); }));
            jobs.forEach((_, j) => {
                if ([...riding.values()].includes(j)) return;
                const op = operations.filter(({ job, delivered }) => job === j && delivered <= clock).at(-1);
                if (!op) { out.push(crate(stock(j), j + 1)); return; }
                if (op.step === 2 && clock >= op.end) return; // the job is done
                const k = shelves.get(op.machine) ?? 0, [x, y] = corner(op.machine);
                shelves.set(op.machine, k + 1);
                out.push(crate([x + 32 - 4 * k, y + 32 - 3 * k], j + 1));
            });
            const shown = steady(time, opened - 0.3, 0.3);
            robots.forEach(({ way }, r) => {
                const p = between(onFloor(way[step]), onFloor(way[Math.min(step + 1, way.length - 1)]), part);
                out.push(element('g', { opacity: shown },
                    element('rect', { x: p[0] - 9, y: p[1] - 9, width: 18, height: 18, rx: 5, fill: GOLD, stroke: BLUE, 'stroke-width': 1.5 })
                    + (riding.has(r) ? crate(p, riding.get(r) + 1) : dot(p, 3, BLUE))));
            });
            if (time > opened) {
                for (const { job, machine, start, end } of operations) {
                    if (start >= clock) continue;
                    const x = across(start), width = across(Math.min(end, clock)) - x;
                    out.push(element('rect', { x: x + 0.6, y: row(machine), width: Math.max(0.1, width - 1.2), height: gantt.bar, rx: 2, fill: GOLD }));
                    if (width > 13) out.push(label([x + width / 2, row(machine) + gantt.bar / 2 + 5.5], job + 1, { fill: '#1f2b4d' }));
                }
                if (clock < finish) out.push(stroke(`M${short(across(clock))} ${gantt.top - 8}V${row(4) + gantt.bar + 9}`, WHITE, 1.5));
            }
            return out.join('');
        },
        caption(time) {
            if (time < opened) return 'Machines trade places to shorten trips between them.';
            if (time < opened + running / 2) return 'Four robots carry jobs between machines without colliding.';
            if (time < opened + running) return 'Each bar shows when a machine works on a numbered job.';
            return `Loaded robots travel ${Math.round(less)}% less. The last job finishes ${Math.round(sooner)}% sooner.`;
        }
    };
}

/* ---------------------------------------- Mobility, scene 3: drones that look for wildfires in Alberta */

const fires = alberta.grid.map(line => [...line].map(ch => (ch === '.' ? null : parseInt(ch, 36))));
for (const [x, y, count] of alberta.overflow) fires[y][x] = count;
const province = { scale: 224 / fires.length, x: 14, y: 8 };
const onProvince = ([x, y]) => [province.x + province.scale * x, province.y + province.scale * y];
const protectedCells = fires.flatMap((line, y) => line.flatMap((count, x) => (count === null ? [] : [{ x, y, count }])));
const heat = count => Math.min(0.95, 0.22 + 0.16 * Math.sqrt(count));

const albertaMap = (() => {
    const levels = [cell => cell.count === 0, cell => cell.count > 0 && cell.count < 3, cell => cell.count > 2 && cell.count < 8, cell => cell.count > 7];
    const size = short(province.scale), runs = level => {
        const list = [];
        for (const { x, y } of protectedCells.filter(level)) {
            const last = list.at(-1);
            if (last && last.y === y && last.x + last.long === x) last.long++;
            else list.push({ x, y, long: 1 });
        }
        return list.map(({ x, y, long }) => `M${onProvince([x, y]).map(short).join(' ')}h${short(size * long)}v${size}h-${short(size * long)}z`).join('');
    };
    return levels.map((level, k) => element('path', { d: runs(level), fill: k ? EMBER : WHITE, opacity: [0.14, 0.4, 0.7, 1][k] })).join('') + polygon(pairsOf(alberta.border).map(onProvince), { fill: 'none', stroke: WHITE, 'stroke-width': 1.3 });
})();

function patrolAlberta(random) {
    const wide = 9, high = 7, share = sum(protectedCells.map(cell => cell.count));
    // An area of 49 cells that grows from a past fire, preferring cells with more fires.
    let left = random() * share;
    const seed = protectedCells.find(cell => (left -= cell.count) < 0) ?? protectedCells[0];
    const area = [seed], has = (x, y) => area.some(cell => cell.x === x && cell.y === y);
    while (area.length < 49) {
        const xs = area.map(cell => cell.x), ys = area.map(cell => cell.y);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const border = new Map();
        for (const { x, y } of area) {
            for (const [u, v] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) {
                const count = fires[v]?.[u];
                if (count === undefined || count === null || has(u, v)) continue;
                if (Math.max(x1, u) - Math.min(x0, u) >= wide || Math.max(y1, v) - Math.min(y0, v) >= high) continue;
                const key = `${u} ${v}`, old = border.get(key);
                border.set(key, { x: u, y: v, count, touch: (old?.touch ?? 0) + 1 });
            }
        }
        if (!border.size) return null;
        const choices = [...border.values()], weight = cell => (0.7 + cell.count) * cell.touch ** 2;
        let left = random() * sum(choices.map(weight));
        area.push(choices.find(cell => (left -= weight(cell)) < 0) ?? choices[0]);
    }
    const [x0, y0] = [Math.min(...area.map(c => c.x)), Math.min(...area.map(c => c.y))];
    const [w, h] = [Math.max(...area.map(c => c.x)) - x0 + 1, Math.max(...area.map(c => c.y)) - y0 + 1];
    const total = sum(area.map(cell => cell.count));
    if (total < 60 || area.filter(cell => cell.count > 1).length < 16) return null;

    const cells = area.map(({ x, y }) => [x - x0, y - y0]), risk = area.map(cell => cell.count);
    const center = [0, 1].map(k => sum(cells.map(cell => cell[k])) / cells.length);
    const depot = nearest(cells, center), { routes, seen } = planPatrol(cells, risk, depot, { random });
    const covered = Math.round(100 * seen / total);
    if (covered < 60 || covered > 94 || routes.some(route => route.length < 5)) return null;

    const size = Math.min(292 / w, 216 / h), ox = 166 + (300 - size * w) / 2, oy = (HEIGHT - size * h) / 2;
    const at = ([x, y]) => [ox + size * (x + 0.5), oy + size * (y + 0.5)];
    const own = new Set(cells.map(String)), outline = [];
    for (const [x, y] of cells) {
        for (const [dx, dy, a, b] of [[1, 0, [1, 0], [1, 1]], [-1, 0, [0, 0], [0, 1]], [0, 1, [0, 1], [1, 1]], [0, -1, [0, 0], [1, 0]]]) {
            if (!own.has(String([x + dx, y + dy]))) outline.push([[x + a[0], y + a[1]], [x + b[0], y + b[1]]]);
        }
    }
    const zoomed = outline.map(line => through(line.map(([x, y]) => [ox + size * x, oy + size * y]))).join('');
    const small = outline.map(line => through(line.map(([x, y]) => onProvince([x + x0, y + y0])))).join('');
    const corner = onProvince([x0 + w, y0 + h / 2]);

    const flights = routes.map(route => {
        const path = route.map(i => at(cells[i])), views = [];
        let flown = 0;
        route.forEach((i, k) => { // when each cell comes into view
            if (!k) return;
            for (const c of seenBetween(cells, cells[route[k - 1]], cells[i])) {
                const [p, q] = [path[k - 1], path[k]], d = distance(p, q), m = at(cells[c]);
                views.push([c, flown + clamp(((m[0] - p[0]) * (q[0] - p[0]) + (m[1] - p[1]) * (q[1] - p[1])) / d ** 2) * d]);
            }
            flown += distance(path[k - 1], path[k]);
        });
        return { path, views, length: flown };
    });
    const seconds = 9, longest = Math.max(...flights.map(flight => flight.length));
    return {
        alt: `A map of Alberta zooms in on 49 squares, each ${alberta.cellKm} km across. Two drones patrol the area. Gold outlines mark squares whose centers are within ${alberta.cellKm / 2} km of either route. These squares accounted for ${seen} of ${total} July wildfires in this area from ${alberta.years[0]} to ${alberta.years[1]}.`,
        seconds,
        backdrop: albertaMap + stroke(small, BLUE, 4) + stroke(small, WHITE, 2)
            + stroke(through([[corner[0] + 3, corner[1]], [ox - 8, HEIGHT / 2]]), WHITE, 1, { 'stroke-dasharray': '1 4', opacity: 0.8 })
            + cells.map((cell, i) => {
                const [x, y] = at(cell);
                return element('rect', {
                    x: x - size / 2 + 0.5, y: y - size / 2 + 0.5, width: size - 1, height: size - 1, fill: risk[i] ? EMBER : WHITE, opacity: risk[i] ? heat(risk[i]) : 0.12
                });
            }).join('') + stroke(zoomed, WHITE, 2),
        draw(time) {
            const gone = longest * steady(time, 0.5, seconds - 0.8), seen = new Set(), trails = [], drones = [];
            for (const { path, views, length } of flights) {
                const flown = gone >= length ? path : along(path, gone);
                trails.push(stroke(through(flown), BLUE, 6), stroke(through(flown), GOLD, 3));
                for (const [c, when] of views) if (gone >= when && gone > 0) seen.add(c);
                if (gone < length) drones.push(droneIcon(flown.at(-1)));
            }
            const looked = [...seen].map(c => {
                const [x, y] = at(cells[c]);
                return element('rect', { x: x - size / 2 + 2.5, y: y - size / 2 + 2.5, width: size - 5, height: size - 5, rx: 2, fill: 'none', stroke: GOLD, 'stroke-width': 1.6 });
            });
            return looked.join('') + trails.join('') + square(at(cells[depot]), 7) + drones.join('');
        },
        caption(time) {
            if (time < 3.5) return `Orange marks July fires in Alberta from ${alberta.years[0]} to ${alberta.years[1]}.`;
            if (time < 7) return `Gold marks squares with centers within ${alberta.cellKm / 2} km of a drone’s path.`;
            return `Patrolled squares account for ${covered}% of past July fires in this area.`;
        }
    };
}

/* ---------------------------------------- Mobility, scene 4: payments that bring a grocery truck to more people */

const najuRoads = roadNetwork(naju);
const districts = naju.districts.map(({ people, stop, shape }) => ({ people, stop, shape: pairsOf(shape) }));
const najuMap = naju.rivers.map(river => stroke(through(pairsOf(river)), RIVER, 4)).join('') + roadsOf(najuRoads)
    + stroke(districts.map(({ shape }) => through(shape) + 'Z').join(''), MIST, 0.8, { opacity: 0.5, 'stroke-dasharray': '1 2.5' });
const ones = set => set.toString(2).replaceAll('0', '').length;
export const won = value => `₩${value.toLocaleString('en-US')}`;

/** Place every payment near its stop, leaving room for labels on small screens. */
function priceTags(points, payments) {
    const taken = [], tags = [];
    for (const [i, amount] of payments) {
        const [x, y] = points[i + 1];
        const choices = [[0, -26], [0, 26], [-62, 0], [62, 0], [-45, -32], [45, -32], [-45, 32], [45, 32]];
        const spot = choices.map(([dx, dy]) => [clamp(x + dx, 48, WIDTH - 48), y + dy]).find(([u, v]) =>
            v >= 17 && v <= HEIGHT - 17 && points.every(([a, b]) => Math.abs(a - u) >= 56 || Math.abs(b - v) >= 23)
            && taken.every(([a, b]) => Math.abs(a - u) >= 96 || Math.abs(b - v) >= 34));
        if (!spot) return null;
        taken.push(spot);
        tags.push(stroke(through([[x, y], spot]), GOLD, 2) + label([spot[0], spot[1] + 5], won(amount), {
            fill: '#1f2b4d', stroke: GOLD, 'stroke-width': 8, 'stroke-linejoin': 'round', 'paint-order': 'stroke'
        }));
    }
    return tags.join('');
}

function payVendor(random) {
    const { places } = najuRoads, { km } = naju, depot = pick(random, naju.shops), start = shortestPaths(najuRoads, depot);
    const near = districts.filter(({ stop }) => stop >= 0 && stop !== depot && start.length[stop] < 18 * km);
    const stops = shuffled(near, random).slice(0, 10);
    if (stops.length < 10 || new Set(stops.map(({ stop }) => stop)).size < 10) return null;

    const ways = [start, ...stops.map(({ stop }) => shortestPaths(najuRoads, stop))], at = [depot, ...stops.map(({ stop }) => stop)];
    const days = 3, keep = 0.6, budget = 5000 * integer(random, 4, 12); // won
    // From 1 next to a large shop down to 0 far away from all of them.
    const nearby = ways.slice(1).map(way => Math.exp(-Math.min(...naju.shops.map(shop => way.length[shop])) / km / 4));
    const { alone, days: plan, spent } = planPayments({
        D: ways.map(way => at.map(j => way.length[j] / km)),
        revenue: stops.map(({ people }) => 120 * Math.sqrt(people)), perDistance: 300, limit: 50,
        access: nearby.map(v => 0.05 + v), keep, days, budget
    });
    const before = ones(alone.set), reached = ones(plan.reduce((sets, { set }) => sets | set, 0));
    if (plan.length < days || reached < before + 3 || before < 3 || spent < 5000) return null;
    if (plan.some(({ set, total }) => ones(set) < 3 || total < 500) || new Set(plan.map(({ set }) => set)).size < days) return null;

    const route = tour => {
        const path = [places[depot]], passed = [0];
        tour.slice(1).forEach((j, k) => {
            path.push(...ways[tour[k]].trace(at[j]).slice(1));
            passed.push(lengthOf(path));
        });
        return { path, length: passed.at(-1), passed };
    };
    const own = route(alone.tour), tours = [], points = at.map(i => places[i]);
    // Round the running total for display, so stop amounts add up to each day and all three days.
    let paid = 0;
    for (const { tour, pay } of plan) {
        const previous = Math.round(paid), payments = [];
        for (const [i, value] of pay) {
            if (value <= 0) continue;
            const amount = Math.round(paid + value) - Math.round(paid);
            if (!amount) return null;
            payments.push([i, amount]);
            paid += value;
        }
        const tags = priceTags(points, payments);
        if (!tags) return null;
        tours.push({ ...route(tour), tour, tags, daily: won(Math.round(paid) - previous) });
    }
    const first = 2.6, pace = 3.2, paying = 0.7, driving = 2, seconds = first + days * pace;
    const dayAt = time => clamp(Math.floor((time - first) / pace), -1, days - 1);
    const summary = seconds - 0.4, total = won(Math.round(paid));

    return {
        alt: `A grocery truck near Naju serves ${before} districts without subsidies. The vendor chooses the most profitable route each day, accepting the proposed route when profits tie. With ${total} in subsidies over three days, it reaches ${reached} districts. Gold marks the districts served. Payments are rounded to whole won.`,
        seconds,
        backdrop: najuMap + stops.map(({ shape }, i) => polygon(shape, {
            fill: WHITE, 'fill-opacity': 0.3 - 0.24 * nearby[i], stroke: WHITE, 'stroke-width': 1
        })).join(''),
        draw(time) {
            const usual = smooth(time, 0.2, 1.7), today = dayAt(time), begin = first + pace * today;
            const state = stops.map(() => 0), fills = [], routes = [], trucks = [];
            tours.slice(0, today + 1).forEach(({ path, length, passed, tour, tags }, day) => {
                const gone = day < today ? length : length * smooth(time, begin + paying, driving);
                if (day) state.forEach((v, i) => { state[i] = v * (day < today ? keep : 1 - (1 - keep) * steady(time, begin, paying)); });
                tour.slice(1, -1).forEach((i, k) => { if (gone > 0 && gone >= passed[k + 1]) state[i - 1]++; });
                if (day < today || time >= summary) {
                    routes.push(stroke(through(path), GOLD, 2, { opacity: time >= summary ? 0.9 : 0.5 }));
                    return;
                }
                const driven = gone >= length ? path : along(path, gone), shown = steady(time, begin, paying);
                if (gone) routes.push(stroke(through(driven), BLUE, 6), stroke(through(driven), GOLD, 3.2));
                routes.push(element('g', { opacity: shown }, tags));
                if (gone < length) trucks.push(truckIcon(driven.at(-1), gone ? heading(driven) : heading(path.slice(0, 2))));
            });
            state.forEach((v, i) => {
                if (v > 0.01) fills.push(polygon(stops[i].shape, { fill: GOLD, 'fill-opacity': 0.6 * Math.min(1, v), stroke: GOLD, 'stroke-width': 1.2 }));
            });
            const trip = usual ? stroke(through(along(own.path, usual * own.length)), WHITE, 2.5, { 'stroke-dasharray': '5 5', opacity: today < 0 ? 1 : 0.7 }) : '';
            const marks = stops.map(({ stop }, i) => (state[i] > 0 ? dot(places[stop], 5.5, GOLD, { stroke: BLUE, 'stroke-width': 1.5 }) : ringAt(places[stop], 4.5, WHITE, 2)));
            if (today < 0) trucks.push(truckIcon(along(own.path, usual * own.length).at(-1), heading(usual ? along(own.path, usual * own.length) : own.path.slice(0, 2))));
            return fills.join('') + trip + routes.join('') + marks.join('') + square(places[depot], 6) + trucks.join('');
        },
        caption(time) {
            if (time < first) return `Near Naju, a grocery truck serves ${before} districts without subsidies.`;
            if (time >= summary) return `With ${total} over 3 days, the truck reaches ${reached} districts, up from ${before}.`;
            const day = dayAt(time), { daily, tour } = tours[day];
            if (!day) return `With ${daily} on day 1, the vendor accepts the plan if profits tie.`;
            return `The truck serves ${tour.length - 2} districts on day ${day + 1} with ${daily} in subsidies.`;
        }
    };
}

/* ---------------------------------------- The figures */

/** The scenes of each card in playing order, and the seed of the problem in its still version. */
export const figures = {
    agentic: { scenes: [reviseSolver, splitMatrix, scoreRelaxations], seed: 2 },
    'cutting-plane': { scenes: [cutRounds, separateRoutes, decodeRoutes], seed: 7 },
    emerging: { scenes: [sampleCuts, moveSupply, shrinkCircuit], seed: 26 },
    mobility: { scenes: [deliverInDaejeon, runWorkshop, patrolAlberta, payVendor], seed: 3 }
};

/** The problem that a card shows first. */
export const opening = ({ scenes, seed }) => pose(scenes[0], randomizer(seed));
