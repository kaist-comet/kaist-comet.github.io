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
//   EMBER        past wildfires

import { alberta, daejeon, naju } from './sector-maps.js';
import { buildRoutes, chooserWeights, coarsen, routePolicy, scoreCut } from './sector-networks.js';
import {
    allCuts, bestAssignment, bestRoutes, blocksOf, boundScore, branchAndBound, clip, cutRepeatedly, distance, findBlocks, floor, greedyKnapsack,
    haul, hull, improveLayout, integerPoints, pairs, permuteIntoBlocks, planPatrol, planPayments, planTruckAndDrone, qaoa, randomizer, relaxation, reorder,
    roadNetwork, routingRelaxation, runFactory, searchBlock, seenBetween, shortestPaths, shortestTour, shuffled, transportByPdhg,
    truthTable, tuneQaoa, vehiclesFor, violations
} from './sector-solvers.js';

export const WIDTH = 480, HEIGHT = 240;
const BLUE = '#3d5285', WHITE = '#fff', MIST = '#b4c0db', GOLD = '#f4ae33', EMBER = '#f08a6c', RIVER = '#5a73ac';

/* ---------------------------------------- SVG and timing helpers */

const short = v => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);

function element(name, attributes, body = '') {
    const list = Object.entries(attributes).map(([key, value]) => ` ${key}="${short(value)}"`).join('');
    return body ? `<${name}${list}>${body}</${name}>` : `<${name}${list}/>`;
}

const dot = ([cx, cy], r, fill, more) => element('circle', { cx, cy, r, fill, ...more });
const ringAt = (p, r, color, width, more) => dot(p, r, BLUE, { stroke: color, 'stroke-width': width, ...more });
const through = points => 'M' + points.map(p => p.map(short).join(' ')).join('L');
const stroke = (d, color, width, more) => element('path', {
    d, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...more
});
const polygon = (points, more) => element('path', { d: through(points) + 'Z', 'stroke-linejoin': 'round', ...more });
const label = ([x, y], text, more) => element('text', { x, y, fill: WHITE, 'text-anchor': 'middle', class: 'sector-label', ...more }, text);
const square = ([x, y], r = 8) => element('rect', { x: x - r, y: y - r, width: 2 * r, height: 2 * r, fill: WHITE, stroke: BLUE, 'stroke-width': 2 });
const boxes = (list, size) => list.map(([x, y]) => `M${short(x)} ${short(y)}h${size}v${size}h-${size}z`).join('');

/** A curve drawn up to the fraction `part`. */
const drawn = (d, part, color, width) =>
    (part <= 0 ? '' : stroke(d, color, width, part < 1 ? { pathLength: 1, 'stroke-dasharray': `${short(part)} 2` } : {}));

const clamp = (v, low = 0, high = 1) => Math.min(high, Math.max(low, v));

/** Progress from 0 to 1 of a move that starts at `start` and takes `length` seconds. */
const steady = (time, start, length) => clamp((time - start) / length);
const eased = (time, start, length) => 1 - (1 - steady(time, start, length)) ** 3;
const smooth = (time, start, length) => { const s = steady(time, start, length); return s * s * (3 - 2 * s); };

const between = (p, q, s) => p.map((v, i) => v + s * (q[i] - v));
const lengthOf = points => points.slice(1).reduce((sum, p, i) => sum + distance(points[i], p), 0);

/** The first `length` units of a path through points. */
function along(points, length) {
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
function heading(path) {
    for (let i = path.length - 1; i > 0; i--) {
        const [p, q] = [path[i - 1], path[i]];
        if (distance(p, q) > 0.01) return Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI;
    }
    return 0;
}

const integer = (random, low, high) => low + Math.floor(random() * (high - low + 1));
const pick = (random, list) => list[Math.floor(random() * list.length)];
const sum = list => list.reduce((a, b) => a + b, 0);

/** Repeats `make` until it gives a result. */
export function pose(make, random) {
    for (let tries = 0; tries < 100000; tries++) {
        const result = make(random);
        if (result) return result;
    }
    throw new Error(`${make.name} found no suitable problem`);
}

/* Vehicles are seen from above, like the maps. The blue edge sets them off from the routes. */

const truckIcon = ([x, y], turn) => element('g', { transform: `translate(${short(x)} ${short(y)}) rotate(${short(turn)})` },
    element('rect', { x: -15, y: -9, width: 30, height: 18, rx: 4, fill: BLUE })
    + element('rect', { x: -12.5, y: -6.5, width: 16, height: 13, rx: 1.5, fill: WHITE })
    + element('path', { d: 'M5.5 -6H9.5Q12.5 -6 12.5 -3V3Q12.5 6 9.5 6H5.5Z', fill: WHITE }));

const rotors = [[-6, -6], [6, -6], [-6, 6], [6, 6]];
const droneIcon = ([x, y]) => element('g', { transform: `translate(${short(x)} ${short(y)})` },
    stroke('M-6 -6L6 6M-6 6L6 -6', BLUE, 6.5)
    + rotors.map(p => dot(p, 5.6, BLUE)).join('')
    + stroke('M-6 -6L6 6M-6 6L6 -6', GOLD, 2.5)
    + rotors.map(p => ringAt(p, 3.6, GOLD, 1.8)).join(''));

/* ---------------------------------------- Agentic OR, scene 1: one problem, three versions of the solver */

/** Give every node of a search tree its place among the leaves, and find the way to the best one. */
function arrange({ nodes, bestNode }) {
    let leaves = 0;
    (function place(node) {
        const kids = node.kids.map(i => nodes[i]);
        kids.forEach(place);
        node.across = kids.length ? (kids[0].across + kids[1].across) / 2 : leaves++;
    })(nodes[0]);
    const path = [];
    for (let i = bestNode; i !== null; i = nodes[i].parent) path.unshift(i);
    return { nodes, path, leaves, depth: Math.max(...nodes.map(node => node.depth)) };
}

/** A search tree after `seen` nodes, with the fraction `lit` of the path to the best solution. */
function drawTree({ nodes, path }, seen, lit, size = 1) {
    const at = i => nodes[i].at, edges = [], marks = [];
    nodes.forEach((node, i) => {
        const shown = clamp((seen - i) / 3);
        if (!shown) return;
        const p = node.parent === null ? node.at : between(at(node.parent), node.at, shown);
        if (node.parent !== null) edges.push(through([at(node.parent), p]));
        if (i === path.at(-1) && lit > 0.9) marks.push(dot(p, 5.2 * size, GOLD));
        else if (node.kids.length) marks.push(dot(p, (i ? 3.4 : 5.5) * size * shown, WHITE));
        else marks.push(ringAt(p, 3 * size * shown, MIST, 1.3));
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
        alt: 'Three search trees for the same problem, linked by arrows. Each arrow is a revision of the solver, and each tree is smaller than the one before. The path to the best solution is highlighted.',
        seconds: clock - sending,
        backdrop: '',
        draw: time => rounds.map((round, r) => {
            const seen = (time - round.start) / pace, count = clamp(Math.floor(seen) + 1, 0, round.nodes.length);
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
        caption: () => `Each solver revision shrinks the search: ${sizes.join(', ')} nodes.`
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
            if (tree.nodes.length < 11 || tree.nodes.length > 25) continue;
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
    const slot = 212 / groups.length;
    const parts = groups.map((group, g) => {
        const tree = searches[order[g]], start = [right + 34, 14 + slot * (g + 0.5)], high = slot - 16;
        const x = left + cell * first(group.columns.map(j => places.at(-1).column[j])), y = top + cell * first(group.rows.map(i => places.at(-1).row[i]));
        const down = (WIDTH - 22 - start[0]) / Math.max(...searches.map(search => search.depth));
        const step = Math.min(7.5, high / (tree.leaves - 1)), middle = tree.nodes[0].across;
        for (const node of tree.nodes) {
            const edge = clamp(start[1] - step * middle, 14 + slot * g + 6, 14 + slot * (g + 1) - 6 - step * (tree.leaves - 1));
            node.at = [start[0] + down * node.depth, edge + step * node.across];
        }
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
                if (time > searching) out.push(drawTree(tree, (time - searching) / pace, eased(time, searching + pace * tree.nodes.length, 0.5), 0.82));
            }
            return out.join('');
        },
        caption(time) {
            if (time >= searching) return `${blocks.length} blocks of A, each searched on its own.`;
            if (time >= sorted) return `Relaxing the ${relaxed.length} linking rows splits A into ${blocks.length} blocks.`;
            if (time < wait) return 'Is there structure hidden in the matrix A?';
            return `Round ${Math.floor((time - wait) / pace / 2) + 1} of ${rounds}: permute the columns, then the rows.`;
        }
    };
}

/* ---------------------------------------- Agentic OR, scene 3: bounds that score what the agent proposes */

/** An assignment problem, three relaxations of it, and a fourth that improves on the best. */
function poseRelaxations(random) {
    const count = 10, effort = 20000, jobs = [...Array(count).keys()], machines = [0, 1, 2];
    const load = machines.map(() => jobs.map(() => integer(random, 5, 20)));
    const cost = load.map(row => row.map(a => 35 - a + integer(random, -6, 6)));
    const problem = { cost, load, room: load.map(row => Math.floor(0.8 * sum(row) / machines.length)) };
    const target = bestAssignment(problem), base = sum(jobs.map(j => Math.min(...cost.map(row => row[j]))));
    if (target === Infinity || target - base < 12) return null;

    // A relaxation is the set of rows that it prices out: first the jobs, then the machines.
    const some = (list, low, high) => shuffled(list, random).slice(0, integer(random, low, high));
    const evaluate = rows => {
        const steps = relaxation(problem, { jobs: rows.filter(i => i < count), machines: rows.filter(i => i >= count).map(i => i - count) }, target, effort);
        return { rows, steps, score: boundScore(steps, base, target, effort) };
    };
    const room = machines.map(m => count + m), everything = [...jobs, ...room];
    const families = [jobs, room, some(jobs, 3, 6), [...some(jobs, 3, 7), ...some(room, 1, 1)], some(room, 1, 2)];
    const tries = shuffled(families, random).slice(0, 3).map(evaluate), best = tries.reduce((a, b) => (b.score > a.score ? b : a));
    const scores = tries.map(({ score }) => score).sort((a, b) => a - b);
    if (scores[1] - scores[0] < 0.05 || scores[2] - scores[1] < 0.05 || scores[0] < 0.1) return null;
    for (let k = 0; k < 6; k++) { // the revision adds or drops a few rows of the best proposal
        const flip = some(everything, 1, 3), next = evaluate(everything.filter(i => best.rows.includes(i) !== flip.includes(i)));
        if (next.rows.length && next.score > best.score + 0.04) return { count, effort, target, base, best: tries.indexOf(best), tries: [...tries, next] };
    }
    return null;
}

function scoreRelaxations(random) {
    const problem = poseRelaxations(random);
    if (!problem) return null;
    const { count, effort, target, base, best, tries } = problem, cell = 3.5, wide = 3 * count * cell, high = (count + 3) * cell;
    const left = 22, spot = k => 13 + k * (high + 11), chart = { left: 196, right: 458, top: 36, bottom: 214 };
    const x = used => chart.left + (chart.right - chart.left) * Math.min(1, used / effort);
    const y = bound => chart.bottom - (chart.bottom - chart.top) * clamp((bound - base) / (target - base));

    // Every job has one entry per machine, every machine one entry per job.
    const entries = i => (i < count ? [0, 1, 2].map(m => m * count + i) : [...Array(count).keys()].map(j => (i - count) * count + j));
    const squares = (rows, top) => boxes(rows.flatMap(i => entries(i).map(j => [left + cell * j + 0.4, top + cell * i + 0.4])), cell - 0.8);
    const everything = [...Array(count + 3).keys()];
    const curves = tries.map(({ steps }) => {
        const points = [[x(0), y(base)]];
        for (const { used, bound } of steps) {
            if (used > effort || points.at(-1)[1] - y(bound) < 0.4) continue;
            points.push([x(used), points.at(-1)[1]], [x(used), y(bound)]);
        }
        return [...points, [chart.right, points.at(-1)[1]]];
    });
    const first = 1.2, pace = 1.55, scoring = 1.25, revising = first + 3 * pace + 0.1, last = revising + 1.2;
    const begin = k => (k < 3 ? first + pace * k : last);
    const matrix = (rows, top, gold, opacity) => element('g', { opacity },
        element('rect', { x: left - 3, y: top - 3, width: wide + 6, height: high + 6, rx: 2, fill: BLUE, stroke: gold ? GOLD : MIST, 'stroke-width': gold ? 2.2 : 1 })
        + element('path', { d: squares(everything.filter(i => !rows.includes(i)), top), fill: MIST, opacity: 0.5 })
        + element('path', { d: squares(rows, top), fill: gold ? GOLD : WHITE }));

    return {
        alt: 'Four small constraint matrices with different rows relaxed, each with a score. A chart shows how fast the lower bound of each relaxation rises toward the optimum. The last proposal revises the best one and scores highest.',
        seconds: last + scoring + 0.4,
        backdrop: stroke(`M${chart.left} ${chart.top - 12}V${chart.bottom}H${chart.right}`, MIST, 1.3)
            + stroke(`M${chart.left} ${chart.top}H${chart.right}`, WHITE, 1.5, { 'stroke-dasharray': '2 5' })
            + label([chart.right, chart.top - 9], 'optimum', { 'text-anchor': 'end' })
            + label([chart.right, chart.bottom + 18], 'effort', { 'text-anchor': 'end' }),
        draw(time) {
            const done = tries.map((_, k) => time >= begin(k) + scoring);
            const leader = tries.reduce((top, { score }, k) => (done[k] && (top < 0 || score > tries[top].score) ? k : top), -1);
            const lines = [], list = [];
            tries.forEach(({ rows, score }, k) => {
                const part = smooth(time, begin(k), scoring), gold = k === leader;
                if (k < 3) list.push(matrix(rows, spot(k), gold, steady(time, 0.1 + 0.3 * k, 0.3)));
                else if (time > revising) { // a copy of the best proposal moves down, then some rows change
                    const moved = smooth(time, revising, 0.7);
                    list.push(matrix(time < revising + 0.85 ? tries[best].rows : rows, spot(best) + moved * (spot(3) - spot(best)), gold, 1));
                }
                if (!part) return;
                list.push(label([left + wide + 27, spot(k) + high / 2 + 5.5], (score * part).toFixed(2), gold ? { fill: GOLD } : {}));
                const end = chart.left + part * (chart.right - chart.left), path = curves[k].filter(p => p[0] <= end);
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
            if (time < first) return 'An agent proposes constraints to relax.';
            if (time >= last + scoring) return `Scored by bounds, proposals improve from ${tries[best].score.toFixed(2)} to ${tries[3].score.toFixed(2)}.`;
            if (time >= revising && time < last) return 'The scores guide the next proposal.';
            return `Proposal ${time >= last ? 4 : Math.min(3, Math.floor((time - first) / pace) + 1)}: early, strong lower bounds score high.`;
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
    const solved = cutRepeatedly(corners, cost, { rounds: 13, random, choose: looks => largest(looks.map(look => scoreCut(look).at(-1)[0])) });
    const removed = solved.steps.map(step => areaOf(step.before) - areaOf(step.shape));
    if (!solved.best || solved.steps.length < 7 || sum(removed) < 3.2 || removed.filter(a => a > 0.1).length < 5) return null;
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
    const gap = k => 1 - (value(steps[k]?.peak ?? best) - value(best)) / (value(steps[0].peak) - value(best));
    // The first round is slow enough to follow, the others are faster.
    const length = k => (k ? 0.84 : 2), start = k => 0.5 + (k ? 2 + 0.84 * (k - 1) : 0), chosenAt = k => start(k) + 0.62 * length(k);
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
        alt: 'A polygon over a grid of integer points, next to a small neural network. In every round the network scores four possible cutting planes, and the best one shaves off a fractional corner, until the best integer point is reached.',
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
            const k = cuts.findIndex((_, i) => time < chosenAt(i) + 0.14 * length(i));
            if (k < 0) return `${cuts.length} cuts, chosen by the network, reach the integer optimum.`;
            return k ? `Cut ${k}: ${Math.round(100 * gap(k))}% of the gap closed.` : 'A neural network scores every possible cut.';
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
        if (!sets.length) break;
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
    const slow = 4.4, fast = Math.min(1.2, 6.8 / (rounds.length - 2)), start = r => 0.6 + (r ? slow + fast * (r - 1) : 0), solved = start(rounds.length - 1);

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
    const drive = x => edges.map(([i, j], e) => (x[e] < 0.02 ? '' : stroke(through([places[i], places[j]]), WHITE, 0.8 + 2 * Math.min(1, x[e]), {
        opacity: 0.35 + 0.65 * Math.min(1, x[e]), ...(x[e] < 0.98 ? { 'stroke-dasharray': '4 4' } : {})
    }))).join('');
    const { merges, sets: [found] } = rounds[0], until = merges.findIndex(({ sets, merged }) => merged === found || sets.includes(found)) + 1;
    const visits = vehiclesFor(found, demand, capacity) - rounds[0].missing / 2;

    return {
        alt: 'Customers around a depot, linked by a fractional routing plan. A graph neural network merges customers into groups until it finds one that gets too few trucks. Each such cut raises the lower bound, until the plan consists of complete routes.',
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
                edges.forEach(([i, j], e) => { if (round.x[e] > 0.5) out.push(stroke(through([places[i], places[j]]), GOLD, 3.6, { opacity: done })); });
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
            const begin = start(0);
            if (time < begin) return 'A relaxed routing plan: are there enough trucks for every group?';
            if (time < begin + 2.7) return 'A graph neural network merges customers into groups.';
            if (time < start(1)) return `This group needs ${vehiclesFor(found, demand, capacity)} trucks, but the plan sends only ${Number(visits.toFixed(1))}.`;
            if (time < solved) return `Round ${2 + Math.floor((time - start(1)) / fast)}: each new cut raises the lower bound.`;
            return `After ${rounds.length - 1} rounds of cuts, the plan is optimal.`;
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
    const built = begins.at(-1) + lengths.at(-1), sampling = built + 0.4, sampled = sampling + 3.2, above = Math.round(100 * (best.length / optimum - 1));
    const track = ({ steps }) => through([places[0], ...steps.map(({ to }) => places[to])]);

    return {
        alt: 'A neural network builds truck routes one stop at a time. Lines from the truck show how likely each next customer is. It then samples many plans, and a chart shows their lengths approaching the optimum.',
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
            if (time < built) return 'A neural network picks the next stop. Wider lines are more likely.';
            if (time < sampled) return `It samples more plans: ${time < sampling ? 1 : clamp(2 + Math.floor((time - sampling) / (3.2 / (tries - 1))), 2, tries)} of ${tries}.`;
            return above ? `The best of ${tries} sampled plans is ${above}% longer than the optimum.` : `The best of ${tries} sampled plans is as short as the optimum.`;
        }
    };
}

/* ---------------------------------------- Emerging computing, scene 1: quantum circuits for maximum cut */

const histogram = { left: 22, right: 458, bottom: 224, height: 82 };

function poseCut(random) {
    const qubits = 6, edges = pairs(qubits - 1).filter(() => random() < 0.5);
    const matrix = edges.map(edge => Array.from({ length: qubits }, (_, i) => (edge.includes(i) ? 1 : 0)));
    if (edges.length < 6 || edges.length > 9 || blocksOf(matrix, []).length !== 1 || matrix.some(row => !row.length) || Array.from({ length: qubits }, (_, i) => i).some(i => !edges.some(edge => edge.includes(i)))) return null;
    const sizes = allCuts(edges, qubits), most = Math.max(...sizes), runs = tuneQaoa(sizes, 3).map(layers => {
        const chances = qaoa(sizes, layers);
        return { layers, chances, success: sum([...chances].filter((_, s) => sizes[s] === most)) };
    });
    const [a, b, c] = runs.map(({ success }) => success), likely = [...runs[2].chances].reduce((top, p, s, all) => (p > all[top] + 1e-9 ? s : top), 0);
    if (most === edges.length || sizes[likely] !== most || c < 0.45 || b < a + 0.06 || c < b + 0.06) return null;
    return { qubits, edges, sizes, most, runs, likely };
}

function sampleCuts(random) {
    const problem = poseCut(random);
    if (!problem) return null;
    const { qubits, edges, sizes, most, runs, likely } = problem, wire = i => 20 + 18.5 * i;
    // Gates that do not overlap share a column.
    const columns = [];
    for (const edge of edges) {
        const free = columns.find(column => column.every(([i, j]) => edge[1] < i || edge[0] > j));
        if (free) free.push(edge);
        else columns.push([edge]);
    }
    const left = 22, right = 318, wide = (right - left - 46) / 3, inner = (wide - 22) / columns.length;
    const layerAt = l => left + 34 + wide * l, mixerAt = l => layerAt(l) + wide - 12;
    const ring = Array.from({ length: qubits }, (_, i) => [398 + 50 * Math.cos(Math.PI * (2 * i / qubits - 0.5)), 66 + 46 * Math.sin(Math.PI * (2 * i / qubits - 0.5))]);
    const pitch = (histogram.right - histogram.left) / sizes.length, tallest = Math.max(...runs.flatMap(({ chances }) => [...chances]));
    const pace = 3, start = p => 0.3 + pace * p, running = 1.9;
    const gate = (x, y, name, glow, more = {}) => element('g', more, element('rect', { x: x - 8, y: y - 7.5, width: 16, height: 15, rx: 2, fill: BLUE, stroke: WHITE, 'stroke-width': 1.4 })
        + (glow ? element('rect', { x: x - 8, y: y - 7.5, width: 16, height: 15, rx: 2, fill: WHITE, opacity: 0.6 * glow }) : '')
        + element('text', { x, y: y + 4, fill: WHITE, 'text-anchor': 'middle', style: "font:700 11px 'Lato',sans-serif" }, name));

    return {
        alt: 'A quantum circuit with one, two, then three layers, the graph it works on, and a bar for each measurement outcome. With more layers, the outcomes that cut the most edges become much more likely.',
        seconds: start(3) + 0.3,
        backdrop: stroke(`M${histogram.left} ${histogram.bottom}H${histogram.right}`, MIST, 1.2),
        draw(time) {
            const p = clamp(Math.floor((time - start(0)) / pace), 0, 2), { layers } = runs[p], clock = time - start(p), depth = p + 1, out = [];
            const end = layerAt(depth) + 4, front = left + (end - left) * steady(clock, 0, running), passing = clock > 0 && clock < running;
            const glow = x => (passing ? clamp(1 - Math.abs(front - x) / 14) : 0);
            for (let i = 0; i < qubits; i++) {
                out.push(stroke(`M${left} ${wire(i)}H${short(end)}`, MIST, 1.2));
                if (passing) out.push(stroke(`M${short(Math.max(left, front - 20))} ${wire(i)}H${short(front)}`, WHITE, 2.8));
                out.push(gate(left + 12, wire(i), 'H', glow(left + 12)));
            }
            for (let l = 0; l < depth; l++) {
                const shown = l === p && p ? eased(clock, -0.1, 0.4) : 1;
                columns.forEach((column, c) => column.forEach(([i, j]) => {
                    const x = layerAt(l) + inner * (c + 0.5), more = glow(x);
                    out.push(element('g', { opacity: shown }, stroke(`M${short(x)} ${wire(i)}V${wire(j)}`, WHITE, 1.5 + more) + dot([x, wire(i)], 2.8 + more, WHITE) + dot([x, wire(j)], 2.8 + more, WHITE)));
                }));
                for (let i = 0; i < qubits; i++) out.push(gate(mixerAt(l), wire(i), 'R<tspan font-size="8" dy="2">x</tspan>', glow(mixerAt(l)), { opacity: shown }));
            }
            // The state at this moment: layers before the front have acted, the current one in part.
            const acted = layers.flatMap(([gamma, beta], l) => {
                const phase = clamp((front - layerAt(l)) / (wide - 22)), mixed = clamp((front - mixerAt(l) + 10) / 20);
                return phase ? [[gamma * phase, beta * mixed]] : [];
            });
            const chances = clock >= running ? runs[p].chances : qaoa(sizes, acted), previous = p && clock < 0.35 ? runs[p - 1].chances : null, turned = eased(clock, 0, 0.35);
            const grown = p ? 1 : eased(time, 0, 0.5), found = eased(clock, running, 0.3);
            const bars = { [WHITE]: [], [GOLD]: [] };
            sizes.forEach((size, s) => {
                const chance = previous ? previous[s] + turned * (chances[s] - previous[s]) : chances[s], high = histogram.height * grown * chance / tallest;
                bars[size === most ? GOLD : WHITE].push(`M${short(histogram.left + pitch * s + 0.7)} ${histogram.bottom}v${short(-high)}h${short(pitch - 1.4)}v${short(high)}z`);
            });
            out.push(element('path', { d: bars[WHITE].join(''), fill: WHITE, opacity: 0.75 }), element('path', { d: bars[GOLD].join(''), fill: GOLD }));
            // The graph: which side of the most likely cut each node is on.
            const answer = p === 2 ? found : 0;
            for (const [i, j] of edges) {
                out.push(stroke(through([ring[i], ring[j]]), WHITE, 1.6, { opacity: 0.8 }));
                if (answer && (likely >> i & 1) !== (likely >> j & 1)) out.push(stroke(through([ring[i], ring[j]]), GOLD, 3.2, { opacity: answer }));
            }
            ring.forEach((q, i) => {
                out.push(dot(q, 7.5, BLUE, { stroke: WHITE, 'stroke-width': 2 }));
                if (answer) out.push(dot(q, 7.5, likely >> i & 1 ? GOLD : BLUE, { stroke: GOLD, 'stroke-width': 2.5, opacity: answer }));
            });
            return out.join('');
        },
        caption(time) {
            const p = clamp(Math.floor((time - start(0)) / pace), 0, 2), done = time >= start(p) + running, layers = `${p + 1} ${p ? 'layers' : 'layer'}`;
            if (done) return `${layers}: a best cut in ${Math.round(100 * runs[p].success)}% of all measurements.`;
            return p ? `QAOA with ${layers}, for the same graph.` : 'A quantum circuit (QAOA) looks for the cut with the most edges.';
        }
    };
}

/* ---------------------------------------- Emerging computing, scene 2: a large linear program, all entries at once */

/** A few hills, as shares that add up to 1. */
function hills(random, count) {
    const list = Array.from({ length: integer(random, 2, 3) }, () => [random(), 0.05 + 0.1 * random(), 0.4 + random()]);
    const heights = Array.from({ length: count }, (_, i) => 0.08 + sum(list.map(([at, width, high]) => high * Math.exp(-((((i + 0.5) / count - at) / width) ** 2) / 2))));
    return heights.map(v => v / sum(heights));
}

const table = { left: 50, top: 46, cell: 8.5, rows: 18, columns: 30 };

function moveSupply(random) {
    const { rows: m, columns: n, cell } = table, supply = hills(random, m), demand = hills(random, n);
    const cost = supply.map((_, i) => demand.map((_, j) => ((i + 0.5) / m - (j + 0.5) / n) ** 2));
    const curves = [[], []], snapshots = [];
    transportByPdhg({ cost, supply, demand }, { restart: true }, (k, plan, error, restarted) => {
        curves[0].push([k, error, restarted]);
        if (!snapshots.length || k > 1.035 * snapshots.at(-1).k + 2) snapshots.push({ k, plan: Float32Array.from(plan) });
        else snapshots.last = { k, plan };
    });
    const steps = curves[0].at(-1)[0];
    if (steps < 500 || steps > 2600) return null;
    if (snapshots.last) snapshots.push({ k: steps, plan: Float32Array.from(snapshots.last.plan) });
    transportByPdhg({ cost, supply, demand }, { restart: false, most: 12000 }, (k, plan, error) => { curves[1].push([k, error]); });
    const plain = curves[1].at(-1)[0];
    if (plain < 1.3 * steps || plain >= 12000) return null;

    const chart = { left: 338, right: 458, top: 34, bottom: 202 }, span = Math.min(plain, 1.7 * steps);
    const x = k => chart.left + (chart.right - chart.left) * k / span, y = error => chart.top + (chart.bottom - chart.top) * clamp(-Math.log10(error) / 4);
    const lines = curves.map(curve => {
        const points = [];
        for (const [k, error, restarted] of curve) {
            if (k <= span && (restarted || !points.length || x(k) - points.at(-1)[0] > 0.8)) points.push([x(k), y(error), k, restarted]);
        }
        return points;
    });
    const peak = [...snapshots.at(-1).plan].sort((a, b) => b - a)[Math.floor(0.03 * m * n)], right = table.left + cell * n, bottom = table.top + cell * m;
    const bars = supply.map((v, i) => { const long = 26 * v / Math.max(...supply); return [table.left - 5 - long, table.top + cell * i + 0.7, long, cell - 1.4]; })
        .concat(demand.map((v, j) => { const long = 26 * v / Math.max(...demand); return [table.left + cell * j + 0.7, table.top - 5 - long, cell - 1.4, long]; }));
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
    const seconds = 9.5, number = v => v.toLocaleString('en-US');

    // Few steps at first, when every one of them changes the picture, and then faster and faster.
    const reached = time => { const s = steady(time, 0.3, seconds - 0.8); return (8 * (steps / 8) ** s + steps * s ** 2.4) / 2; };

    return {
        alt: 'A table of shipments from supplies on the left to demands at the top. All entries change together, and a blurred table sharpens into a thin optimal plan. A chart shows the error falling faster with restarts than without.',
        seconds,
        backdrop: element('path', { d: bars.map(([x, y, w, h]) => `M${short(x)} ${short(y)}h${short(w)}v${short(h)}h${short(-w)}z`).join(''), fill: WHITE })
            + element('rect', { x: table.left - 1.5, y: table.top - 1.5, width: right - table.left + 3, height: bottom - table.top + 3, fill: WHITE, 'fill-opacity': 0.08, stroke: MIST, 'stroke-width': 1 })
            + stroke(`M${chart.left} ${chart.top - 8}V${chart.bottom}H${chart.right}`, MIST, 1.3)
            + label([chart.left + 10, chart.top], 'error', { 'text-anchor': 'start' }) + label([chart.right, chart.bottom + 18], 'steps', { 'text-anchor': 'end' }),
        draw(time) {
            const k = time === Infinity ? steps : reached(time), s = snapshots.findLastIndex(shot => shot.k <= k), out = [s < 0 ? '' : picture(s)];
            const finished = eased(time, seconds - 0.5, 0.4), upTo = (points, limit) => points.filter(point => point[2] <= limit);
            const slow = upTo(lines[1], finished ? k + finished * (span - k) : k), quick = upTo(lines[0], k);
            if (slow.length) out.push(stroke(through(slow.map(p => p.slice(0, 2))), WHITE, 1.6, { opacity: 0.75 }));
            if (quick.length) {
                out.push(stroke(through(quick.map(p => p.slice(0, 2))), GOLD, 2.6));
                for (const point of quick) if (point[3]) out.push(dot(point, 3.4, GOLD, { stroke: BLUE, 'stroke-width': 1 }));
            }
            return out.join('');
        },
        caption(time) {
            if (time < 0.6) return 'PDHG plans shipments from supply (left) to demand (top).';
            if (time >= seconds - 0.5) return `${number(steps)} steps with restarts (gold), ${number(plain)} without.`;
            return `Step ${number(Math.max(1, Math.floor(reached(time))))}: a GPU can update all ${m * n} entries at once.`;
        }
    };
}

/* ---------------------------------------- Emerging computing, scene 3: quantum circuits from decision diagrams */

const operations = [(a, b) => a & b, (a, b) => a | b, (a, b) => a ^ b];

function poseFunction(random) {
    const count = 6, v = shuffled([0, 1, 2, 3, 4, 5], random), [p, q, r, s, t] = Array.from({ length: 5 }, () => pick(random, operations));
    const table = truthTable(x => t(s(p(x[v[0]], x[v[1]]), q(x[v[2]], x[v[3]])), r(x[v[4]], x[v[5]])), count);
    const steps = reorder(table, shuffled([0, 1, 2, 3, 4, 5], random)), first = steps[0].circuit, last = steps.at(-1).circuit;
    if (steps.length < 3 || steps.length > 4 || steps.some(({ diagram }) => diagram.nodes.length < 6)) return null;
    if (first.gates.length > 40 || first.lines.length > 19 || first.gates.length < 22 || last.cost > 0.62 * first.cost) return null;
    return { count, steps };
}

function shrinkCircuit(random) {
    const problem = poseFunction(random);
    if (!problem) return null;
    const { count, steps } = problem, levelAt = k => 22 + 30 * k, frame = { left: 48, right: 226 }, ends = { 0: [100, 214], 1: [174, 214] };

    // Places of the nodes: one level for each variable, parents above the middle of their children.
    const layouts = steps.map(({ order, diagram: { nodes, one } }) => {
        const at = new Map([[0n, ends[0]], [one, ends[1]]]), rank = new Map([[0n, 0.3], [one, 0.7]]), levels = order.map((_, k) => nodes.filter(node => node.level === k));
        for (let sweep = 0; sweep < 6; sweep++) {
            for (const level of [...levels].reverse()) {
                const wish = level.map(node => [(rank.get(node.high) + rank.get(node.low)) / 2 + (sweep && node.parents?.length ? (sum(node.parents.map(p => rank.get(p.f) ?? 0.5)) / node.parents.length) : 0.5), node]);
                wish.sort((a, b) => a[0] - b[0]).forEach(([, node], k) => rank.set(node.f, (k + 0.5) / level.length));
            }
            if (!sweep) nodes.forEach(node => { node.parents = nodes.filter(other => other.high === node.f || other.low === node.f); });
        }
        const widest = Math.max(...levels.map(level => level.length)), gap = Math.min(46, (frame.right - frame.left) / Math.max(1, widest - 1));
        levels.forEach((level, k) => level.forEach(node => {
            const place = rank.get(node.f) * level.length - 0.5;
            at.set(node.f, [(frame.left + frame.right) / 2 + gap * (place - (level.length - 1) / 2), levelAt(k)]);
        }));
        return at;
    });

    // One scale for all circuits, so that their sizes can be compared.
    const box = { left: 262, right: 458, top: 18, bottom: 202 }, largest = steps[0].circuit;
    const across = (box.right - box.left - 8) / Math.max(...steps.map(({ circuit }) => circuit.gates.length)), down = (box.bottom - box.top) / Math.max(largest.lines.length - 1, ...steps.map(({ circuit }) => circuit.lines.length - 1));
    const round = Math.min(4, 0.42 * down);
    const drawCircuit = ({ lines, gates }, part, color, opacity) => {
        const shown = part * gates.length, end = box.left + across * gates.length + 8, wires = [], dots = [], turns = [];
        lines.forEach((_, i) => wires.push(`M${box.left} ${short(box.top + down * i)}H${short(end)}`));
        gates.slice(0, Math.ceil(shown)).forEach(({ controls, target }, g) => {
            const x = box.left + 6 + across * g, y = i => box.top + down * i, all = [...controls, target];
            turns.push(`M${short(x)} ${short(y(Math.min(...all)) - (target === Math.min(...all) ? round : 0))}V${short(y(Math.max(...all)) + (target === Math.max(...all) ? round : 0))}`);
            turns.push(`M${short(x - round)} ${short(y(target))}a${short(round)} ${short(round)} 0 1 0 ${short(2 * round)} 0a${short(round)} ${short(round)} 0 1 0 ${short(-2 * round)} 0`);
            controls.forEach(i => dots.push(dot([x, y(i)], Math.min(2.4, 0.3 * down), color)));
        });
        return element('g', { opacity }, stroke(wires.join(''), MIST, 0.8, { opacity: 0.7 }) + stroke(turns.join(''), color, 1.3) + dots.join(''));
    };
    const first = 2.2, pace = 2.6, moving = 0.9, building = 1.1, start = k => (k ? first + pace * (k - 1) : 0.2), costs = steps.map(({ circuit }) => circuit.cost);
    const color = k => (k === steps.length - 1 ? GOLD : WHITE);

    return {
        alt: 'A binary decision diagram and the quantum circuit made from it. Variables move to other levels of the diagram, which loses nodes, and the circuit gets shorter each time.',
        seconds: start(steps.length - 1) + moving + building + 0.3,
        backdrop: '',
        draw(time) {
            const k = clamp(time < first ? 0 : 1 + Math.floor((time - first) / pace), 0, steps.length - 1), now = steps[k], old = steps[Math.max(0, k - 1)];
            const moved = k ? smooth(time, start(k), moving) : 1, grown = k ? 1 : eased(time, 0, 0.6), out = [];
            const [from, to] = [layouts[Math.max(0, k - 1)], layouts[k]], place = f => (from.has(f) && to.has(f) ? between(from.get(f), to.get(f), moved) : to.get(f) ?? from.get(f));
            const visible = f => (!to.has(f) ? 1 - moved : !from.has(f) ? moved : 1) * grown;
            const link = (node, child, opacity, dashed) => {
                const [p, q] = [place(node), place(child)], far = distance(p, q) || 1, side = dashed ? -2 : 2;
                return stroke(through([[p[0] + side, p[1]], between([q[0] + side, q[1]], [p[0] + side, p[1]], 7 / far)]), MIST, 1.3, { opacity, ...(dashed ? { 'stroke-dasharray': '3 3' } : {}) });
            };
            const oldNodes = new Map(old.diagram.nodes.map(node => [node.f, node])), newNodes = new Map(now.diagram.nodes.map(node => [node.f, node]));
            for (const f of new Set([...oldNodes.keys(), ...newNodes.keys()])) {
                for (const kind of ['high', 'low']) {
                    const [a, b] = [oldNodes.get(f)?.[kind], newNodes.get(f)?.[kind]];
                    if (a === b) out.push(link(f, a, grown, kind === 'low'));
                    else {
                        if (a !== undefined && moved < 1) out.push(link(f, a, (1 - moved) * grown, kind === 'low'));
                        if (b !== undefined && moved) out.push(link(f, b, moved * grown, kind === 'low'));
                    }
                }
            }
            for (const f of new Set([...oldNodes.keys(), ...newNodes.keys()])) out.push(dot(place(f), 6, WHITE, { opacity: visible(f), stroke: BLUE, 'stroke-width': 1.5 }));
            for (const value of [0, 1]) {
                const [x, y] = ends[value];
                out.push(element('rect', { x: x - 9, y: y - 9, width: 18, height: 18, rx: 2, fill: BLUE, stroke: WHITE, 'stroke-width': 1.6 }), label([x, y + 5.5], String(value)));
            }
            now.order.forEach((variable, level) => {
                const before = old.order.indexOf(variable), jumped = Math.abs(before - level) > 1 || (Math.abs(before - level) === 1 && old.order.filter((v, i) => now.order[i] !== v).length === 2);
                out.push(label([20, levelAt(before + moved * (level - before)) + 5.5], `x<tspan font-size="11" dy="3">${variable + 1}</tspan>`, { opacity: grown, ...(k && jumped && moved < 1 ? { fill: GOLD } : {}) }));
            });
            // The circuit of the last order stays until the new one is built.
            const built = k ? steady(time, start(k) + moving, building) : steady(time, 0.7, 1.2);
            if (k && built < 1) out.push(drawCircuit(old.circuit, 1, WHITE, built ? 0.25 * (1 - built) : 1 - 0.75 * moved));
            if (built) out.push(drawCircuit(now.circuit, built, color(k), 1));
            const value = built >= 1 || !k ? costs[k] : Math.round(costs[k - 1] + built * (costs[k] - costs[k - 1]));
            if (built || k) out.push(label([box.right, 228], `cost ${k || built >= 1 ? value : Math.round(built * value)}`, { 'text-anchor': 'end', ...(built >= 1 && k === steps.length - 1 ? { fill: GOLD } : {}) }));
            return out.join('');
        },
        caption(time) {
            const k = clamp(time < first ? 0 : 1 + Math.floor((time - first) / pace), 0, steps.length - 1);
            if (time >= start(steps.length - 1) + moving + building) return `A better order of the variables cuts the quantum cost from ${costs[0]} to ${costs.at(-1)}.`;
            return k ? 'Moving a variable changes the diagram and its circuit.' : 'A decision diagram turns into a quantum circuit.';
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
    const road = ways.map(way => stops.map(j => way.length[j])), air = stops.map(i => stops.map(j => distance(places[i], places[j]) / 2));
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
        alt: 'A street map of Daejeon. A truck follows the roads from KAIST; dotted lines show a drone leaving the truck, serving a customer, and rejoining the truck at a later stop.',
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
                let drone = driven.at(-1);
                if (leg.flight) {
                    const flown = over ? leg.flight : along(leg.flight, 2 * spent);
                    flights.push(stroke(through(flown), GOLD, 3, { 'stroke-dasharray': '1 7' }));
                    if (flown.length > 2) served.add(leg.customer);
                    drone = flown.at(-1);
                }
                if (!over && clock < total) vehicles.push(truckIcon(driven.at(-1), heading(driven)), droneIcon(drone));
            }
            const customers = stops.slice(1).map((place, k) => {
                if (!served.has(k + 1)) return ringAt(places[place], 5, WHITE, 2);
                return dot(places[place], byDrone.has(k + 1) ? 7 : 5.5, byDrone.has(k + 1) ? GOLD : WHITE, { stroke: BLUE, 'stroke-width': 1.5 });
            });
            return (roads.length ? stroke(roads.join(''), WHITE, 3) : '') + flights.join('') + customers.join('') + square(depot) + tag + vehicles.join('');
        },
        caption: () => `Daejeon: truck and drone are ${saved}% faster than a truck alone.`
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
    const less = 1 - haul(jobs, layout) / haul(jobs, layouts[0]);
    if (layouts.length < 3 || layouts.length > 4 || less < 0.15) return null;
    const before = runFactory(jobs, layouts[0], { random }), plan = runFactory(jobs, layout, { random });
    if (!before || !plan || plan.finish > 80 || plan.finish > 0.95 * before.finish) return null;

    const { operations, robots, finish } = plan, names = 'ABCDE';
    const trading = 0.85, opened = 0.6 + trading * (layouts.length - 1) + 0.3, running = 8.2;
    const across = t => gantt.left + (gantt.right - gantt.left) * t / finish, row = m => gantt.top + gantt.row * m;
    const stock = j => { const [x, y] = onFloor(floor.stock[j % 2]); return [x - 3 + 3 * (j >> 1), y + 2 - 3 * (j >> 1)]; };
    const tracks = robots.map(({ way }, r) => way.map(v => onFloor(v).map(c => c + 2.6 * (r - 1.5)))); // side by side in the aisles

    return {
        alt: 'A factory floor with five machines and four robots next to a schedule. Machines trade places to shorten the hauling, then robots carry numbered jobs between the machines without colliding, and the schedule fills up.',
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
            if (time < opened) return 'Layout: machines trade places to shorten the hauling.';
            if (time < opened + running) return 'Robots carry jobs between machines without colliding.';
            return `${Math.round(100 * less)}% less hauling, and all jobs are done ${Math.round(100 * (1 - finish / before.finish))}% sooner.`;
        }
    };
}

/* ---------------------------------------- Mobility, scene 3: drones that look for wildfires in Alberta */

const fires = alberta.grid.map(line => [...line].map(ch => (ch === '.' ? null : parseInt(ch, 36))));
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
        alt: 'A map of Alberta with July wildfires from 2006 to 2025, and an enlarged area of 49 cells. Two drones leave a depot and fly over the cells where most fires started.',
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
        caption: () => `Alberta: two drones pass over ${covered}% of past July ignitions here.`
    };
}

/* ---------------------------------------- Mobility, scene 4: payments that bring a grocery truck to more people */

const najuRoads = roadNetwork(naju);
const districts = naju.districts.map(({ people, stop, shape }) => ({ people, stop, shape: pairsOf(shape) }));
const najuMap = naju.rivers.map(river => stroke(through(pairsOf(river)), RIVER, 4)).join('') + roadsOf(najuRoads)
    + stroke(districts.map(({ shape }) => through(shape) + 'Z').join(''), MIST, 0.8, { opacity: 0.5, 'stroke-dasharray': '1 2.5' });
/** A price tag: dark text on a gold outline of its own, which fits any text size. */
const tag = (p, text, opacity) => element('g', { opacity, 'stroke-linejoin': 'round' },
    label(p, text, { stroke: BLUE, 'stroke-width': 11 }) + label(p, text, { fill: '#1f2b4d', stroke: GOLD, 'stroke-width': 7.5, 'paint-order': 'stroke' }));
const ones = set => set.toString(2).replaceAll('0', '').length;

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
    const own = route(alone.tour), tours = plan.map(({ tour, pay }) => ({ ...route(tour), tour, pay }));
    const first = 2.5, pace = 2.9, paying = 0.6, driving = 2, seconds = first + days * pace;
    const won = value => `\u20a9${(value / 1000).toFixed(1)}k`;
    const total = `\u20a9${(100 * Math.round(spent / 100)).toLocaleString('en-US')}`;

    return {
        alt: 'A road map of the area around Naju in southwestern Korea with its districts. A grocery truck first drives its most profitable route. Over three days, payments at some stops lead it to districts far from large shops.',
        seconds,
        backdrop: najuMap + stops.map(({ shape }, i) => polygon(shape, {
            fill: WHITE, 'fill-opacity': 0.3 - 0.24 * nearby[i], stroke: WHITE, 'stroke-width': 1
        })).join(''),
        draw(time) {
            const usual = smooth(time, 0.2, 1.7), today = clamp(Math.floor((time - first) / pace), -1, days - 1), begin = first + pace * today;
            const state = stops.map(() => 0), fills = [], routes = [], labels = [], trucks = [], visited = new Set();
            tours.slice(0, today + 1).forEach(({ path, length, passed, tour, pay }, day) => {
                const gone = day < today ? length : length * smooth(time, begin + paying, driving);
                if (day) state.forEach((v, i) => { state[i] = v * (day < today ? keep : 1 - (1 - keep) * steady(time, begin, paying)); });
                tour.slice(1, -1).forEach((i, k) => { if (gone > 0 && gone >= passed[k + 1]) state[i - 1]++; });
                if (day < today) {
                    routes.push(stroke(through(path), GOLD, 1.6, { opacity: 0.5 }));
                    return;
                }
                const driven = gone >= length ? path : along(path, gone), shown = steady(time, begin, paying);
                if (gone) routes.push(stroke(through(driven), BLUE, 6), stroke(through(driven), GOLD, 3.2));
                const taken = [];
                tour.slice(1, -1).forEach((i, k) => {
                    if (gone > 0 && gone >= passed[k + 1]) visited.add(i - 1);
                    const [x, y] = places[at[i]], amount = pay.get(i - 1), spot = [clamp(x, 28, WIDTH - 28), y < 32 ? y + 23 : y - 13];
                    if (amount < 50 || taken.some(p => Math.abs(p[0] - spot[0]) < 54 && Math.abs(p[1] - spot[1]) < 22)) return;
                    taken.push(spot);
                    labels.push(tag(spot, won(amount), shown));
                });
                if (gone < length) trucks.push(truckIcon(driven.at(-1), gone ? heading(driven) : heading(path.slice(0, 2))));
            });
            state.forEach((v, i) => {
                if (v > 0.01) fills.push(polygon(stops[i].shape, { fill: GOLD, 'fill-opacity': 0.6 * Math.min(1, v), stroke: GOLD, 'stroke-width': 1.2 }));
            });
            const trip = usual ? stroke(through(along(own.path, usual * own.length)), WHITE, 2.5, { 'stroke-dasharray': '5 5', opacity: today < 0 ? 1 : 0.7 }) : '';
            const marks = stops.map(({ stop }, i) => (visited.has(i) ? dot(places[stop], 5.5, GOLD, { stroke: BLUE, 'stroke-width': 1.5 }) : ringAt(places[stop], 4.5, WHITE, 2)));
            if (today < 0) trucks.push(truckIcon(along(own.path, usual * own.length).at(-1), heading(usual ? along(own.path, usual * own.length) : own.path.slice(0, 2))));
            return fills.join('') + trip + routes.join('') + marks.join('') + square(places[depot], 6) + labels.join('') + trucks.join('');
        },
        caption(time) {
            if (time < first) return 'Around Naju, a grocery truck drives its most profitable route.';
            if (time >= seconds - 0.3) return `${total} in payments: the truck reaches ${reached} districts instead of ${before}.`;
            return `Day ${Math.floor((time - first) / pace) + 1}: payments make other stops worth the drive.`;
        }
    };
}

/* ---------------------------------------- The figures */

/** The scenes of each card in playing order, and the seed of the problem in its still version. */
export const figures = {
    agentic: { scenes: [reviseSolver, splitMatrix, scoreRelaxations], seed: 2 },
    'cutting-plane': { scenes: [cutRounds, separateRoutes, decodeRoutes], seed: 7 },
    emerging: { scenes: [sampleCuts, moveSupply, shrinkCircuit], seed: 10 },
    mobility: { scenes: [deliverInDaejeon, runWorkshop, patrolAlberta, payVendor], seed: 3 }
};

/** The problem that a card shows first. */
export const opening = ({ scenes, seed }) => pose(scenes[0], randomizer(seed));
