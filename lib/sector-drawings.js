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
import {
    bestAssignment, blocksOf, boundScore, branchAndBound, clip, cutRepeatedly, cutSize, distance, findBlocks, floor, greedyKnapsack,
    haul, hull, improveLayout, integerPoints, pdhg, planPatrol, planPayments, planTruckAndDrone, randomizer, relaxation, roadNetwork,
    runFactory, searchBlock, seenBetween, shortestPaths, shortestTour, shuffled, tunedQaoa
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

/** A hidden block structure that the search finds, and a problem for every block. */
function poseBlocks(random) {
    const { count, matrix } = hideBlocks(random);
    if (matrix.some(row => row.filter(Boolean).length < 2) || matrix[0].some((_, j) => matrix.every(row => !row[j]))) return null;
    const steps = findBlocks(matrix, 0.45), { blocks, relaxed } = steps.at(-1);
    if (blocks.length !== count || relaxed.length !== count - 1 || blocks.some(block => block.rows.length < 3)) return null;
    const searches = blocks.map(block => arrange(searchBlock({
        values: block.columns.map(() => integer(random, 5, 20)),
        rows: block.rows.map(i => block.columns.map(j => matrix[i][j])),
        limits: block.rows.map(i => Math.floor(0.5 * sum(matrix[i])))
    })));
    return searches.every(tree => tree.nodes.length > 10 && tree.nodes.length < 26 && tree.path.length > 2) && { matrix, steps, searches };
}

function splitMatrix(random) {
    const problem = poseBlocks(random);
    if (!problem) return null;
    const { matrix, steps, searches } = problem;

    // An order of rows and columns for every step: blocks together, relaxed rows at the bottom.
    const orders = [{ rows: matrix.map((_, i) => i), columns: matrix[0].map((_, j) => j) }];
    for (const { relaxed, blocks } of steps.slice(1)) {
        const last = orders.at(-1), rank = { rows: [], columns: [] };
        last.rows.forEach((i, k) => { rank.rows[i] = k; });
        last.columns.forEach((j, k) => { rank.columns[j] = k; });
        const mean = (list, rank) => sum(list.map(v => rank[v])) / (list.length || 1);
        const groups = blocks.map(block => {
            let { rows, columns } = block;
            const r = [...rank.rows], c = [...rank.columns];
            for (let k = 0; k < 12; k++) { // neighbors in the matrix become neighbors in the picture
                columns = columns.map(j => [mean(rows.filter(i => matrix[i][j]), r), j]).sort((a, b) => a[0] - b[0]).map(a => a[1]);
                columns.forEach((j, k) => { c[j] = k; });
                rows = rows.map(i => [mean(columns.filter(j => matrix[i][j]), c), i]).sort((a, b) => a[0] - b[0]).map(a => a[1]);
                rows.forEach((i, k) => { r[i] = k; });
            }
            return { rows, columns, at: mean(block.columns, rank.columns) };
        }).sort((a, b) => a.at - b.at);
        orders.push({ rows: [...groups.flatMap(g => g.rows), ...relaxed], columns: groups.flatMap(g => g.columns), groups });
    }
    const places = orders.map(({ rows, columns }) => {
        const row = [], column = [];
        rows.forEach((i, k) => { row[i] = k; });
        columns.forEach((j, k) => { column[j] = k; });
        return { row, column };
    });

    const cell = Math.min(10, 206 / matrix.length, 240 / matrix[0].length), left = 22, top = (HEIGHT - cell * matrix.length) / 2;
    const right = left + cell * matrix[0].length, entries = matrix.flatMap((row, i) => row.flatMap((v, j) => (v ? [[i, j]] : [])));
    const { relaxed } = steps.at(-1), { groups } = orders.at(-1), blocks = steps.at(-1).blocks;
    const wait = 1, pace = 1.7, found = wait + pace * (steps.length - 1), searching = found + 0.9, length = 3.4;
    const slot = 212 / groups.length;
    const parts = groups.map((group, g) => {
        const tree = searches[blocks.findIndex(block => block.columns.includes(group.columns[0]))];
        const start = [right + 34, 14 + slot * (g + 0.5)], x = left + cell * orders.at(-1).columns.indexOf(group.columns[0]);
        const y = top + cell * orders.at(-1).rows.indexOf(group.rows[0]), high = slot - 16;
        const down = (WIDTH - 22 - start[0]) / Math.max(...searches.map(search => search.depth));
        const step = Math.min(7.5, high / (tree.leaves - 1)), middle = tree.nodes[0].across;
        for (const node of tree.nodes) {
            const edge = clamp(start[1] - step * middle, 14 + slot * g + 6, 14 + slot * (g + 1) - 6 - step * (tree.leaves - 1));
            node.at = [start[0] + down * node.depth, edge + step * node.across];
        }
        return { tree, x, y, width: cell * group.columns.length, height: cell * group.rows.length };
    });

    return {
        alt: 'The nonzero entries of a constraint matrix, sorted into blocks along the diagonal. A few highlighted rows link the blocks. Each block has a small search tree of its own.',
        seconds: searching + length + 0.5,
        backdrop: '',
        draw(time) {
            const step = Math.floor(clamp((time - wait) / pace, 0, steps.length - 1));
            const [from, to] = [places[step], places[Math.min(step + 1, steps.length - 1)]];
            const moved = smooth(time, wait + pace * step + 0.45, pace - 0.65);
            const active = steps[Math.min(time > wait ? step + 1 : step, steps.length - 1)].relaxed;
            const at = ([i, j]) => [
                left + cell * (from.column[j] + moved * (to.column[j] - from.column[j])) + 0.6,
                top + cell * (from.row[i] + moved * (to.row[i] - from.row[i])) + 0.6
            ];
            const size = short(cell - 1.2), split = eased(time, found, 0.6);
            const out = [element('rect', {
                x: left - 4, y: top - 4, width: right - left + 8, height: cell * matrix.length + 8, rx: 2, fill: 'none', stroke: MIST, 'stroke-width': 1.5
            })];
            if (split) {
                for (const { x, y, width, height } of parts) {
                    out.push(element('rect', { x: x - 1, y: y - 1, width: width + 2, height: height + 2, rx: 2, fill: WHITE, opacity: 0.2 * split }));
                }
            }
            const gold = new Set(active);
            out.push(element('path', { d: boxes(entries.filter(([i]) => !gold.has(i)).map(at), size), fill: WHITE }));
            if (active.length) out.push(element('path', { d: boxes(entries.filter(([i]) => gold.has(i)).map(at), size), fill: GOLD }));
            for (const { tree, x, y, width, height } of parts) {
                const reach = eased(time, found + 0.4, 0.5);
                if (!reach) continue;
                const edge = [x + width + 3, y + height / 2];
                out.push(stroke(through([edge, between(edge, tree.nodes[0].at, reach)]), MIST, 1.3, { 'stroke-dasharray': '1 4' }));
                const pace = length / Math.max(...searches.map(search => search.nodes.length));
                if (time > searching) out.push(drawTree(tree, (time - searching) / pace, eased(time, searching + pace * tree.nodes.length, 0.5), 0.82));
            }
            return out.join('');
        },
        caption(time) {
            const step = clamp(Math.floor((time - wait - 0.45) / pace) + 1, 0, steps.length - 1);
            if (time >= searching) return `${blocks.length} blocks of A, each searched on its own.`;
            if (!step) return 'Is there structure hidden in the matrix A?';
            const parts = steps[step].blocks.length;
            return `Relaxing ${step} ${step > 1 ? 'rows' : 'row'} splits A into ${parts} ${parts > 1 ? 'blocks' : 'block'}.`;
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

/* ---------------------------------------- ML for mathematical optimization: one shallow cut after another */

const plane = { unit: 40, x: 28, y: 228, columns: 12, rows: 6 };
const dial = { center: [36, 36], radius: 20 };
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
    const corners = hull(Array.from({ length: 6 }, () => [0.1 + 10.9 * random(), 0.1 + 5.3 * random()]));
    if (corners.length < 4 || corners.some(p => onPlane(p)[0] + onPlane(p)[1] < 118)) return null;
    if (corners.some((p, i) => distance(p, corners.at(i - 1)) < 1.4) || areaOf(corners) < 18) return null;
    const angle = integer(random, 0, 71) * 5, turn = angle * Math.PI / 180, cost = [Math.cos(turn), Math.sin(turn)];
    const value = p => cost[0] * p[0] + cost[1] * p[1];
    const solved = cutRepeatedly(corners, cost, { pool: 4, rounds: 14, random });
    const removed = solved.steps.map(step => areaOf(step.before) - areaOf(step.shape));
    if (!solved.best || solved.steps.length < 7 || sum(removed) < 3.8 || removed.filter(a => a > 0.1).length < 5) return null;
    return { corners, angle, value, ...solved };
}

function cutRounds(random) {
    const problem = poseCuts(random);
    if (!problem) return null;
    const { corners, angle, value, points, steps, best } = problem;
    const cuts = steps.map(({ peak, cut, offers, before, shape }) => ({
        peak: onPlane(peak), line: chord(before, cut, 14), edge: chord(before, cut, 0), shape,
        removed: clip(before, cut.map(v => -v)).map(onPlane), offers: offers.map(row => chord(before, row, 14))
    }));
    const gap = k => 1 - (value(steps[k]?.peak ?? best) - value(best)) / (value(steps[0].peak) - value(best));
    const pace = Math.min(1, 10 / cuts.length), start = k => 0.5 + pace * k;

    const inside = new Set(points.map(String)), turn = angle * Math.PI / 180, tip = [
        dial.center[0] + dial.radius * Math.cos(turn), dial.center[1] - dial.radius * Math.sin(turn)
    ];
    const lattice = [];
    for (let x = 0; x < plane.columns; x++) {
        for (let y = 0; y < plane.rows; y++) {
            const p = onPlane([x, y]);
            if (distance(p, dial.center) > dial.radius + 10) lattice.push(inside.has(String([x, y])) ? dot(p, 4.2, WHITE) : dot(p, 1.8, MIST));
        }
    }
    return {
        alt: 'A polygon over a grid of integer points. One cutting plane after another shaves off a fractional corner, keeps every integer point, and leads to the best one.',
        seconds: start(cuts.length) + 0.4,
        // The objective: the direction in which the plan should improve.
        backdrop: polygon(corners.map(onPlane), { fill: 'none', stroke: MIST, 'stroke-width': 1.3, 'stroke-opacity': 0.7 })
            + ringAt(dial.center, dial.radius, MIST, 1.3) + stroke(through([dial.center, between(dial.center, tip, 0.6)]), WHITE, 2.5)
            + element('path', {
                d: `M${short(tip[0] + 4)} ${short(tip[1])}l-12 -6v12z`, fill: WHITE, transform: `rotate(${-angle} ${tip.map(short).join(' ')})`
            }) + dot(dial.center, 2.5, WHITE),
        draw(time) {
            let shape = corners, marker = cuts[0].peak;
            const fading = [], past = [], now = [];
            cuts.forEach((cut, k) => {
                const offered = eased(time, start(k), 0.2 * pace), chosen = eased(time, start(k) + 0.3 * pace, 0.25 * pace);
                const gone = eased(time, start(k) + 0.52 * pace, 0.35 * pace), aged = eased(time, start(k + 1), 0.4 * pace);
                if (offered && chosen < 1) {
                    for (const offer of cut.offers) now.push(stroke(through(offer), MIST, 1.3, { opacity: 0.8 * offered * (1 - chosen) }));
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
                + (solved ? dot(marker, 5.5 + 2 * solved, GOLD) : ringAt(marker, 5, WHITE, 2.2));
        },
        caption(time) {
            const k = clamp(Math.floor((time - start(0) - 0.5 * pace) / pace) + 1, 0, cuts.length);
            if (!k) return 'The relaxed optimum sits in a fractional corner.';
            if (k === cuts.length) return `${k} cuts, one at a time, reach the integer optimum.`;
            return `Cut ${k}: ${Math.round(100 * gap(k))}% of the gap closed.`;
        }
    };
}

/* ---------------------------------------- Emerging computing: a quantum circuit, and PDHG */

const wires = [48, 96, 144, 192], circuit = { left: 22, right: 230, rx: 190 };
const saddle = { center: [364, 120], unit: 50, reach: 84 };
const everyEdge = [[0, 1], [2, 3], [1, 2], [0, 2], [1, 3], [0, 3]];

function circuitAndDescent(random) {
    // A connected graph on four qubits. Gates that do not overlap share a column.
    const edges = pose(() => {
        const list = everyEdge.filter(() => random() < 0.65);
        const matrix = list.map(edge => wires.map((_, i) => (edge.includes(i) ? 1 : 0)));
        return list.length > 2 && blocksOf(matrix, []).length === 1 && list;
    });
    const columns = [];
    for (const edge of edges) {
        const free = columns.find(column => column.every(([i, j]) => edge[1] < i || edge[0] > j));
        if (free) free.push(edge);
        else columns.push([edge]);
    }
    const gap = Math.min(30, 100 / (columns.length + 1)), first = (50 + circuit.rx) / 2 - gap * (columns.length - 1) / 2;
    const { chances } = tunedQaoa(edges, 4), shots = 8;
    const state = Array.from({ length: shots }, () => {
        let left = random();
        return Math.max(0, chances.findIndex(chance => (left -= chance) < 0));
    }).reduce((a, b) => (cutSize(edges, b) > cutSize(edges, a) ? b : a));

    const turn = 2 * Math.PI * random(), away = saddle.reach * (0.85 + 0.15 * random()) / saddle.unit;
    const optimum = { rhs: 3, cost: 2 }, restart = random() < 0.5;
    const trail = pdhg(optimum, [optimum.rhs + away * Math.cos(turn), optimum.cost + away * Math.sin(turn)], {
        step: 0.16 + 0.14 * random(), restart
    }).map(({ at: [x, y], restart }) => ({
        at: [saddle.center[0] + saddle.unit * (x - optimum.rhs), saddle.center[1] - saddle.unit * (y - optimum.cost)], restart
    }));
    const steps = trail.filter(point => !point.restart).length - 1;

    const length = 3, seconds = 7, { center: [cx, cy] } = saddle;
    const gate = (x, y, name, glow) => element('rect', {
        x: x - 14, y: y - 14, width: 28, height: 28, rx: 3, fill: BLUE, stroke: WHITE, 'stroke-width': 2
    }) + (glow ? element('rect', { x: x - 14, y: y - 14, width: 28, height: 28, rx: 3, fill: WHITE, opacity: 0.55 * glow }) : '') + element('text', {
        x, y: y + 5.5, fill: WHITE, 'font-family': 'Lato, sans-serif', 'font-size': 16, 'font-weight': 700, 'text-anchor': 'middle'
    }, name);

    return {
        alt: 'Left, a four-qubit quantum optimization circuit. Right, the iterates of a primal-dual method spiraling into the optimal point.',
        seconds,
        backdrop: stroke(through([[cx - 104, cy], [cx + 104, cy]]), MIST, 1, { opacity: 0.55 })
            + stroke(through([[cx, cy - 108], [cx, cy + 108]]), MIST, 1, { opacity: 0.55 }),
        draw(time) {
            // A pulse runs along the four wires and ends in the measurement.
            const out = [], front = circuit.left + (circuit.right - circuit.left) * steady(time, 0.2, length);
            const passing = front < circuit.right, glow = x => (passing ? clamp(1 - Math.abs(front - 8 - x) / 22) : 0);
            for (const y of wires) {
                out.push(stroke(through([[circuit.left, y], [circuit.right, y]]), MIST, 1.5));
                if (passing && front > circuit.left) out.push(stroke(through([[Math.max(circuit.left, front - 26), y], [front, y]]), WHITE, 3.5));
            }
            for (const y of wires) out.push(gate(50, y, 'H', glow(50)));
            columns.forEach((column, c) => {
                const x = first + gap * c, more = 1.6 * glow(x);
                for (const [i, j] of column) {
                    out.push(stroke(through([[x, wires[i]], [x, wires[j]]]), WHITE, 2 + more), dot([x, wires[i]], 5 + more, WHITE), dot([x, wires[j]], 5 + more, WHITE));
                }
            });
            for (const y of wires) out.push(gate(circuit.rx, y, 'R<tspan font-size="12" dy="3">x</tspan>', glow(circuit.rx)));
            wires.forEach((y, i) => out.push(passing ? ringAt([circuit.right, y], 7, MIST, 1.5)
                : dot([circuit.right, y], 7, state >> i & 1 ? GOLD : BLUE, { stroke: GOLD, 'stroke-width': 2.5 })));

            // The iterates. The early ones cover most of the distance, so they get more time.
            const reached = (trail.length - 1) * steady(time, 0.2, seconds - 0.6) ** (trail.length > 70 ? 1.7 : 1.15), whole = Math.floor(reached);
            const path = trail.slice(0, whole + 1), dots = [];
            if (whole < trail.length - 1) path.push({ ...trail[whole + 1], at: between(trail[whole].at, trail[whole + 1].at, reached - whole) });
            let run = [], marked = trail[0].at;
            path.forEach((point, i) => {
                if (point.restart) { // the jump to the average of the last round
                    out.push(stroke(through(run), GOLD, 2.5), stroke(through([run.at(-1), point.at]), GOLD, 1.8, { 'stroke-dasharray': '1 4.5' }));
                    run = [];
                }
                run.push(point.at);
                // Near the optimum the steps get short: no dots on top of each other.
                if (i && i <= whole && distance(point.at, saddle.center) > 12 && distance(point.at, marked) > 7.5) {
                    dots.push(dot(point.at, 2.9, WHITE));
                    marked = point.at;
                }
            });
            out.push(stroke(through(run), GOLD, 2.5), ...dots, whole < trail.length - 1 ? dot(path.at(-1).at, 5, GOLD) : dot(saddle.center, 7, GOLD));
            out.push(ringAt(trail[0].at, 6.5, WHITE, 2.5));
            return out.join('');
        },
        caption: () => `QAOA cuts ${cutSize(edges, state)} of ${edges.length} edges. ${restart ? 'Restarted PDHG' : 'PDHG'} takes ${steps} steps.`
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
    'cutting-plane': { scenes: [cutRounds], seed: 7 },
    emerging: { scenes: [circuitAndDescent], seed: 10 },
    mobility: { scenes: [deliverInDaejeon, runWorkshop, patrolAlberta, payVendor], seed: 3 }
};

/** The problem that a card shows first. */
export const opening = ({ scenes, seed }) => pose(scenes[0], randomizer(seed));
