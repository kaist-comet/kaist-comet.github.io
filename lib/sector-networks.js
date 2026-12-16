// The small neural networks behind the research figures on the home page. They were trained for
// these figures only, with _tools/train-sector-networks.py, which also writes the weights.

import { weights } from './sector-weights.js';

/* ---------------------------------------- Layers */

/** y = W x + b for one vector. W is stored row by row. */
function dense({ weight, bias, rows, columns }, x) {
    const y = new Float64Array(rows);
    for (let i = 0, k = 0; i < rows; i++) {
        let sum = bias ? bias[i] : 0;
        for (let j = 0; j < columns; j++) sum += weight[k++] * x[j];
        y[i] = sum;
    }
    return y;
}

const sigmoid = v => 1 / (1 + Math.exp(-v));

/** Unpacks the layers of a network: 8-bit numbers in base64, with one scale for each matrix. */
function unpack(network) {
    return Object.fromEntries(Object.entries(network).map(([name, { rows, columns, scale, data, bias }]) => {
        if (!data) return [name, { bias }];
        const bytes = Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
        return [name, { rows, columns, bias, weight: Float64Array.from(new Int8Array(bytes.buffer), v => v * scale) }];
    }));
}

/* ---------------------------------------- Choosing between cutting planes */

const chooser = unpack(weights.cutChooser);

/**
 * Scores a cutting plane from what it looks like (five numbers, see sector-solvers.js). Returns
 * the values of all neurons, layer by layer, scaled to about -1 to 1; the last is the score.
 */
export function scoreCut(look) {
    const one = dense(chooser.one, look).map(Math.tanh), two = dense(chooser.two, one).map(Math.tanh);
    return [look.map((v, i) => Math.tanh((v - chooser.mean.bias[i]) / chooser.std.bias[i])), [...one], [...two], [...dense(chooser.out, two)]];
}

/** The weights between the layers of that network, as matrices, to draw its connections. */
export const chooserWeights = ['one', 'two', 'out'].map(name => {
    const { rows, columns, weight } = chooser[name], spread = name === 'one' ? chooser.std.bias : Array(columns).fill(1);
    return Array.from({ length: rows }, (_, i) => Array.from({ length: columns }, (_, j) => weight[i * columns + j] * spread[j]));
});

/* ---------------------------------------- Finding capacity cuts by graph coarsening */

const finder = unpack(weights.cutFinder), finderLayers = Object.keys(finder).filter(name => name.startsWith('own')).length;

/**
 * A graph neural network: how likely is each node to be in the most violated set? Nodes are the
 * depot (first) and customers or groups of them; share[i] is their demand in vehicle loads, and
 * link[i][j] is the value of the relaxed plan between them.
 */
export function nodeChances(share, link) {
    let state = share.map((d, i) => dense(finder.inp, [i ? 0 : 1, d, Math.ceil(d - 1e-5), link[i].reduce((a, b) => a + b, 0) / 2]).map(Math.tanh));
    for (let l = 0; l < finderLayers; l++) {
        const news = state.map((h, i) => {
            const sum = new Float64Array(h.length);
            link[i].forEach((x, j) => { if (x) for (let k = 0; k < sum.length; k++) sum[k] += x * state[j][k]; });
            const own = dense(finder[`own${l}`], h), near = dense(finder[`near${l}`], sum);
            return h.map((v, k) => v + Math.tanh(own[k] + near[k]));
        });
        state = news;
    }
    return state.map(h => sigmoid(dense(finder.out, h)[0]));
}

/**
 * Neural graph coarsening, as in "A Neural Separation Algorithm for the Rounded Capacity
 * Inequalities": the two nodes most likely on the same side of the cut are merged, and the
 * network looks at the smaller graph again, until only two groups are left. All groups on the
 * way are candidates for a cut. Returns one step per merge: the two sets, and their chances.
 */
export function coarsen(share, link, score = null) {
    const nodes = share.map((d, i) => ({ set: i ? 1 << (i - 1) : 0, share: d, link: [...link[i]] })), steps = [];
    while (nodes.length > 3) {
        const chances = nodeChances(nodes.map(node => node.share), nodes.map(node => node.link));
        let best = -1, pair = null;
        for (let i = 1; i < nodes.length; i++) {
            for (let j = i + 1; j < nodes.length; j++) {
                if (nodes[i].link[j] < 1e-6) continue; // only along the relaxed plan
                const [p, q] = [chances[i], chances[j]], value = score ? score(nodes[i], nodes[j], nodes[i].link[j]) : p * q + (1 - p) * (1 - q);
                if (value > best) [best, pair] = [value, [i, j]];
            }
        }
        if (!pair) break;
        const [i, j] = pair, [a, b] = [nodes[i], nodes[j]];
        steps.push({
            sets: [a.set, b.set], merged: a.set | b.set, chances, nodes: nodes.map(node => node.set),
            likely: nodes.reduce((set, node, k) => (chances[k] > 0.5 ? set | node.set : set), 0)
        });
        a.set |= b.set;
        a.share += b.share;
        nodes.forEach((node, k) => {
            if (k !== i && k !== j) node.link[i] += node.link[j];
            a.link[k] += b.link[k];
        });
        a.link[i] = 0;
        nodes.splice(j, 1);
        nodes.forEach(node => node.link.splice(j, 1));
    }
    return steps;
}

/* ---------------------------------------- Building routes one stop at a time */

const router = unpack(weights.routeBuilder), HEADS = 4, WIDTH = 32, PART = WIDTH / HEADS;
const routerLayers = Object.keys(router).filter(name => /^q\d/.test(name)).length;

const normalize = h => {
    const mean = h.reduce((a, b) => a + b, 0) / h.length, spread = Math.sqrt(h.reduce((a, b) => a + (b - mean) ** 2, 0) / h.length + 1e-5);
    return h.map(v => (v - mean) / spread);
};

/** Chances proportional to exp(score); closed places get none. */
function softmax(scores, open = null) {
    let top = -Infinity, total = 0;
    scores.forEach((v, i) => { if (!open || open[i]) top = Math.max(top, v); });
    const out = scores.map((v, i) => { const e = !open || open[i] ? Math.exp(v - top) : 0; total += e; return e; });
    return out.map(v => v / total);
}

/** Attention with several heads: each query collects `values`, weighted by how well its key fits. */
function attend(query, keys, values, open = null) {
    const out = new Float64Array(WIDTH);
    for (let h = 0; h < HEADS; h++) {
        const from = h * PART, scores = keys.map(key => {
            let sum = 0;
            for (let k = from; k < from + PART; k++) sum += query[k] * key[k];
            return sum / Math.sqrt(PART);
        });
        softmax(scores, open).forEach((chance, i) => {
            if (chance) for (let k = from; k < from + PART; k++) out[k] += chance * values[i][k];
        });
    }
    return out;
}

/**
 * An attention model for vehicle routing (after Kool et al.), trained with reinforcement
 * learning. Place 0 is the depot; coordinates are in units of the map width, and share[i] is
 * the demand in vehicle loads. Returns a function that gives the chance of every next place
 * from the current place, the free part of the vehicle, and the customers still waiting.
 */
export function routePolicy(places, share) {
    if (share.some(d => d > 1)) throw new RangeError('A customer needs more than one truckload');
    const plus = (a, b) => a.map((v, k) => v + b[k]);
    let state = places.map(([x, y], i) => (i ? dense(router.inp, [x, y, share[i]]) : dense(router.depot, [x, y])));
    for (let l = 0; l < routerLayers; l++) {
        const calm = state.map(normalize), [q, k, v] = ['q', 'k', 'v'].map(name => calm.map(h => dense(router[name + l], h)));
        state = state.map((h, i) => plus(h, dense(router[`o${l}`], attend(q[i], k, v))));
        state = state.map(h => plus(h, dense(router[`g${l}`], dense(router[`f${l}`], normalize(h)).map(a => Math.max(0, a)))));
    }
    state = state.map(normalize);
    const mean = state[0].map((_, k) => state.reduce((sum, h) => sum + h[k], 0) / state.length);
    const [keys, values, goals] = ['dk', 'dv', 'key'].map(name => state.map(h => dense(router[name], h)));
    return (at, free, waiting) => {
        const open = places.map((_, i) => (i ? waiting.has(i) && share[i] <= free + 1e-6 : at !== 0));
        const query = dense(router.do, attend(dense(router.ctx, [...state[at], ...mean, free]), keys, values, open));
        return softmax(goals.map(goal => 10 * Math.tanh(goal.reduce((sum, v, k) => sum + v * query[k], 0) / Math.sqrt(WIDTH))), open);
    };
}

/** Drives until all customers are served. `pick` takes the chances and returns a place. */
export function buildRoutes(places, share, policy, pick) {
    const waiting = new Set(places.keys()), steps = [];
    waiting.delete(0);
    for (let at = 0, free = 1; waiting.size || at;) {
        const chances = waiting.size ? policy(at, free, waiting) : places.map((_, i) => +!i), next = pick(chances);
        if (!(chances[next] > 0)) throw new Error('The chosen stop is unavailable');
        steps.push({ from: at, to: next, chances });
        waiting.delete(next);
        free = next ? free - share[next] : 1;
        at = next;
    }
    return steps;
}
