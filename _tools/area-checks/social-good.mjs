// Checks of the Optimization for Social Good figure (lib/areas/social-good.js), run by
// _tools/check-area-figure.mjs and _tools/build-sector-figures.mjs. The reference answers do not
// use the code under test: every reserve of small problems, a plain flood fill, and the finished
// drawings read back from their markup.

import assert from 'node:assert/strict';
import { BLUE, GOLD, opening, pose, RIVER, WHITE } from '../../lib/sector-drawings.js';
import { randomizer } from '../../lib/sector-solvers.js';
import { bestReserve, figure, floodLevels } from '../../lib/areas/social-good.js';

const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));
const sum = list => list.reduce((a, b) => a + b, 0);
/** Set bits, counted without the module's countBits. */
const bits = v => [...v.toString(2)].filter(c => c === '1').length;

/* ---------------------------------------- Reading a drawing back */

/** The map: 9 × 6 cells of 32 units from (10, 24). The tally: columns from x 320, the futures 10 units further. */
const MAP = { left: 10, top: 24, cell: 32, columns: 9 };
const PITCH = 140 / 9, columnX = c => 320 + PITCH * c + (c ? 10 : 0);
const SLOTS = [[-8.2, -8.2], [8.2, -8.2], [0, 0], [-8.2, 8.2], [8.2, 8.2]];
const cellAt = ([x, y]) => Math.floor((y - MAP.top) / MAP.cell) * MAP.columns + Math.floor((x - MAP.left) / MAP.cell);
const middleOf = i => [MAP.left + MAP.cell * (i % MAP.columns + 0.5), MAP.top + MAP.cell * (Math.floor(i / MAP.columns) + 0.5)];

/** The rects, circles and paths of some markup, each with its tag and attributes. */
const elementsOf = markup => [...markup.matchAll(/<(rect|circle|path)\b([^>]*?)\/?>/g)].map(([, tag, attributes]) =>
    ({ tag, ...Object.fromEntries([...attributes.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])) }));
const pointsOf = d => [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => [+x, +y]);
const boxMiddle = points => [0, 1].map(k => (Math.min(...points.map(p => p[k])) + Math.max(...points.map(p => p[k]))) / 2);
/** A count read from a bar, which must have grown to a whole number of species. */
const whole = v => { assert.ok(Math.abs(v - Math.round(v)) < 0.01, `a bar of ${v} species`); return Math.round(v); };

/**
 * The species of every habitat parcel, as bits by cell, from the white marks of the backdrop:
 * circle 0, triangle 1, square 2, diamond 3, plus 4. Each mark must also sit in its own slot.
 */
function habitatOf(backdrop) {
    const species = new Map();
    for (const e of elementsOf(backdrop)) {
        let k = -1, at;
        if (e.tag === 'circle' && e.fill === WHITE) [k, at] = [0, [+e.cx, +e.cy]];
        else if (e.tag === 'rect' && e.fill === WHITE && e.width === e.height) [k, at] = [2, [+e.x + e.width / 2, +e.y + e.height / 2]];
        else if (e.tag === 'path' && e.fill === WHITE && /^M[-\d. L]+Z$/.test(e.d)) {
            const points = pointsOf(e.d);
            [k, at] = [points.length === 3 ? 1 : 3, boxMiddle(points)];
        } else if (e.tag === 'path' && e.stroke === WHITE && /^M[-\d. ]+H[-\d.]+M[-\d. ]+V[-\d.]+$/.test(e.d)) {
            const [[, y], [x]] = pointsOf(e.d.replace(/[HV][-\d.]+/g, ' '));
            [k, at] = [4, [x, y]];
        }
        if (k < 0) continue;
        const cell = cellAt(at), middle = middleOf(cell);
        const slot = SLOTS.findIndex(([dx, dy]) => Math.hypot(at[0] - middle[0] - dx, at[1] - middle[1] - dy) < 2);
        assert.equal(slot, k, `the mark of species ${k} sits in its own slot`);
        species.set(cell, (species.get(cell) ?? 0) | 1 << k);
    }
    return species;
}

/** The position of the light column, in units, or null. */
const litX = markup => {
    const found = markup.match(/<rect x="([-\d.]+)" y="54" width="16.56" height="136"/g) ?? [];
    assert.ok(found.length <= 1, 'one light column at most');
    return found.length ? +found[0].match(/x="([-\d.]+)"/)[1] : null;
};
const litColumn = markup => {
    const x = litX(markup);
    return x === null ? null : many(9, c => c).find(c => Math.abs(x + 2 - columnX(c)) < 0.01) ?? -1;
};

/**
 * One frame of the scene read back: the parcels of each plan (lost when dashed), the bars by
 * column, the light column, and how much each cell is under water or built over.
 */
function frameOf(markup) {
    const frame = { white: [], gold: [], whiteBars: many(9, () => 0), goldBars: many(9, () => 0), lit: litColumn(markup), wet: new Map(), built: new Map() };
    const column = (x, offset) => {
        const c = Math.round((x - offset - 320 - (x - offset > 330 ? 10 : 0)) / PITCH);
        assert.ok(Math.abs(columnX(c) + offset - x) < 0.01, `a bar at x ${x} stands in a column`);
        return c;
    };
    for (const e of elementsOf(markup)) {
        const middle = () => cellAt([+e.x + e.width / 2, +e.y + e.height / 2]);
        if (e.tag === 'rect' && e.rx === '3.5' && e.stroke === WHITE) frame.white.push({ cell: middle(), lost: 'stroke-dasharray' in e, opacity: +(e.opacity ?? 1) });
        else if (e.tag === 'rect' && e.rx === '2.5' && e.fill === GOLD) frame.gold.push({ cell: middle(), lost: 'stroke-dasharray' in e, fill: +(e['fill-opacity'] ?? 1) });
        else if (e.tag === 'rect' && e.fill === 'none' && e['stroke-width'] === '1.6') frame.whiteBars[column(+e.x, 0.8)] = (+e.height + 1.6) / 26;
        else if (e.tag === 'rect' && e.fill === GOLD && !e.rx) frame.goldBars[column(+e.x, PITCH / 2 - 0.5)] = +e.height / 26;
        else if (e.tag === 'rect' && e.fill === BLUE && +e.width > 20) frame.built.set(middle(), +(e.opacity ?? 1)); // a town block
        else if (e.tag === 'path' && e.fill === RIVER) {
            // Every wet cell starts its outline at the middle of its top edge, going right.
            const alpha = +(e.opacity ?? 1);
            for (const [x, y] of [...e.d.matchAll(/M(-?[\d.]+) (-?[\d.]+)H/g)].map(([, x, y]) => [+x, +y])) {
                if (Math.abs((x - MAP.left - MAP.cell / 2) % MAP.cell) > 0.01 || Math.abs((y - MAP.top) % MAP.cell) > 0.01) continue;
                const cell = cellAt([x, y + 1]);
                frame.wet.set(cell, 1 - (1 - (frame.wet.get(cell) ?? 0)) * (1 - alpha));
            }
        }
    }
    return frame;
}

/**
 * For today (0) and every future (1 to 8), a time at which the map shows it and its bars have
 * grown: the last time the light column rests on it before the final caption.
 */
function settledTimes(scene) {
    const times = [], final = scene.caption(Infinity);
    for (let t = 0; scene.caption(t) !== final; t += 0.05) {
        const c = litColumn(scene.draw(t));
        if (c === null || c >= 0) times[c ?? 0] = t;
    }
    return times;
}

/* ---------------------------------------- The solvers */

/** The best reserve of 300 small problems, against every reserve of at most `budget` parcels. */
function checkReserves() {
    const random = randomizer(8), integer = (low, high) => low + Math.floor(random() * (high - low + 1));
    const keptIn = ({ mask, alive }, plan, s) => bits(plan.reduce((v, j) => v | (alive[j] >> s & 1 ? mask[j] : 0), 0));
    // The lexicographic key that each plan maximizes: species today or in the worst future first, then the
    // other, then species over all futures, then habitat over all scenarios.
    const keyOf = (problem, plan, lead) => {
        const kept = many(problem.scenarios, s => keptIn(problem, plan, s)), [today, ...futures] = kept, worst = Math.min(...futures);
        const habitat = sum(plan.map(j => sum(kept.map((_, s) => (problem.alive[j] >> s & 1 ? bits(problem.mask[j]) : 0)))));
        return [...(lead === 'today' ? [today, worst] : [worst, today]), sum(futures), habitat];
    };
    const greater = (a, b) => { const k = a.findIndex((v, i) => v !== b[i]); return k >= 0 && a[k] > b[k]; };
    many(300, () => {
        const n = integer(5, 16), problem = {
            mask: many(n, () => (1 << integer(0, 4)) | (random() < 0.5 ? 1 << integer(0, 4) : 0) | (random() < 0.2 ? 1 << integer(0, 4) : 0)),
            alive: many(n, () => 1 | sum(many(8, f => (random() < 0.7 ? 2 << f : 0)))), // today, then 8 futures
            species: 5, scenarios: 9, budget: integer(2, 4)
        };
        for (const lead of ['today', 'worst']) {
            let best = null;
            (function choose(plan, next) { // every reserve of at most `budget` parcels
                const key = keyOf(problem, plan, lead);
                if (!best || greater(key, best)) best = key;
                if (plan.length < problem.budget) for (let j = next; j < n; j++) choose([...plan, j], j + 1);
            })([], 0);
            const { plan, counts } = bestReserve(problem, lead);
            assert.deepEqual(keyOf(problem, plan, lead), best, `the best reserve, ${lead} first`);
            assert.equal(new Set(plan).size, problem.budget, 'the reserve uses the whole budget');
            assert.deepEqual(counts, many(9, s => keptIn(problem, plan, s)), 'the species kept in every scenario');
        }
    });
}

/** Flood levels against a flood fill from the bottom row, on 200 random grids at 7 sea levels. */
function checkFloodLevels() {
    const random = randomizer(9), columns = 9, n = 54;
    many(200, () => {
        const elevation = many(n, () => 4 * random() - 1), flood = floodLevels(elevation, columns);
        for (const level of [-0.5, 0, 0.3, 0.8, 1.5, 2.2, 3]) {
            const stack = many(columns, c => n - columns + c).filter(i => elevation[i] < level), wet = new Set(stack);
            while (stack.length) {
                const i = stack.pop(), c = i % columns;
                for (const j of [c > 0 ? i - 1 : -1, c < columns - 1 ? i + 1 : -1, i - columns, i + columns]) {
                    if (j >= 0 && j < n && !wet.has(j) && elevation[j] < level) { wet.add(j); stack.push(j); }
                }
            }
            assert.deepEqual(many(n, i => flood[i] < level), many(n, i => wet.has(i)), `sea level ${level}`);
        }
    });
}

/* ---------------------------------------- The figure */

/**
 * In 40 rounds: the caption's numbers are the bars of the finished drawing, the trade-off holds,
 * white keeps at least one species, and the light column is the highest-sea future that is worst
 * for both plans. In today and every future, the dashed parcels are the ones under water or built
 * over, and the species on the other parcels are the bars of that column.
 */
function checkSocialGoodFigure() {
    const [planReserve] = figure.scenes, worst = list => Math.min(...list.slice(1));
    for (const seed of many(40, i => i + 1)) {
        const scene = pose(planReserve, randomizer(seed)), caption = scene.caption(Infinity), habitat = habitatOf(scene.backdrop);
        assert.equal(habitat.size > 0 && Math.max(...habitat.values()) < 32, true, `seed ${seed}: marks of five species`);
        for (let k = 0; k < 5; k++) {
            const parcels = [...habitat.values()].filter(v => v >> k & 1).length;
            assert.ok(parcels >= 4 && parcels <= 7, `seed ${seed}: species ${k} lives in ${parcels} parcels`);
        }
        const final = frameOf(scene.draw(Infinity)), [white, gold] = [final.whiteBars, final.goldBars].map(bars => bars.map(whole));
        const [aToday, bToday, aWorst, bWorst] = caption.match(/\d+/g).map(Number);
        assert.deepEqual([white[0], gold[0], worst(white), worst(gold)], [aToday, bToday, aWorst, bWorst], `seed ${seed}: ${caption}`);
        assert.ok(aToday - bToday >= 1 && aToday - bToday <= 2 && bWorst - aWorst >= 2, `seed ${seed}: white wins today and gold in the worst future: ${caption}`);
        assert.ok(aWorst >= 1, `seed ${seed}: white keeps a species in every future: ${caption}`);
        const both = many(8, f => f + 1).filter(c => white[c] === aWorst && gold[c] === bWorst);
        assert.equal(final.lit, both.at(-1), `seed ${seed}: the map shows the highest-sea future that is worst for both`);
        assert.ok(scene.alt.includes(`white protects ${aToday} today and ${aWorst} in the worst future; gold protects ${bToday} today and ${bWorst} in the worst future`), scene.alt);

        const plans = [final.white, final.gold].map(list => list.map(p => p.cell).sort((a, b) => a - b));
        plans.forEach(plan => assert.equal(new Set(plan).size, 3, `seed ${seed}: three parcels in each plan`));
        const times = settledTimes(scene);
        assert.deepEqual(many(9, c => typeof times[c]), many(9, () => 'number'), `seed ${seed}: the map shows today and each future in turn`);
        for (const [c, frame] of [...times.map((t, c) => [c, frameOf(scene.draw(t))]), [final.lit, final]]) {
            assert.equal(frame.lit ?? 0, c, `seed ${seed}: the light column at ${c}`);
            [[frame.white, frame.whiteBars], [frame.gold, frame.goldBars]].forEach(([parcels, bars], p) => {
                assert.deepEqual(parcels.map(q => q.cell).sort((a, b) => a - b), plans[p], `seed ${seed}: the plans keep their parcels`);
                for (const { cell, lost } of parcels) {
                    const gone = (frame.wet.get(cell) ?? 0) > 0.5 || (frame.built.get(cell) ?? 0) > 0.5;
                    assert.equal(lost, gone, `seed ${seed}, column ${c}: parcel ${cell} of plan ${p} is dashed exactly when under water or built over`);
                }
                const kept = bits(parcels.filter(q => !q.lost).reduce((v, { cell }) => v | (habitat.get(cell) ?? 0), 0));
                assert.equal(whole(bars[c]), kept, `seed ${seed}, column ${c}: the bar of plan ${p} counts the species on its parcels that are left`);
            });
        }
    }
}

/**
 * The map never jumps: the light column glides from column to column, and at the end the map
 * crossfades to the shown future, with no cell, parcel or column changing by much in one frame.
 * After that, the frames are the finished picture.
 */
function checkNoJumpAtTheEnd() {
    const [planReserve] = figure.scenes;
    for (const seed of many(40, i => i + 1)) {
        const scene = pose(planReserve, randomizer(seed)), final = scene.caption(Infinity);
        let end = 0;
        while (scene.caption(end) !== final) end += 0.01;
        const glide = (from, to, step, rule) => {
            let before = null;
            for (let t = from; t <= to + 1e-9; t += step) {
                const now = rule(scene.draw(t));
                if (before) for (const [key, [value, most]] of Object.entries(now)) {
                    if (key in before) assert.ok(Math.abs(value - before[key][0]) <= most, `seed ${seed}, ${key} at ${t.toFixed(3)} s: ${before[key][0]} to ${value}`);
                }
                before = now;
            }
        };
        if (seed <= 10) glide(0, scene.seconds, 1 / 60, markup => (litX(markup) === null ? {} : { light: [litX(markup), 8] }));
        glide(end - 0.1, scene.seconds, 1 / 60, markup => {
            const { white, gold, wet, built } = frameOf(markup), out = {};
            white.forEach(({ cell, opacity }) => { out[`white parcel ${cell}`] = [opacity, 0.1]; });
            gold.forEach(({ cell, fill }) => { out[`gold parcel ${cell}`] = [fill, 0.2]; });
            for (let i = 0; i < 54; i++) out[`water on ${i}`] = [wet.get(i) ?? 0, 0.2];
            for (let i = 0; i < 54; i++) out[`town on ${i}`] = [built.get(i) ?? 0, 0.2];
            return out;
        });
        assert.equal(scene.draw(scene.seconds - 0.01), scene.draw(Infinity), `seed ${seed}: the last frames are the finished picture`);
    }
}

/**
 * The still version: gold gives up one species today and keeps 4 in every future, where white
 * keeps 1. It shows the highest sea, and white loses one parcel to the sea and one to a town.
 */
function checkStill() {
    const still = opening(figure), final = frameOf(still.draw(Infinity));
    assert.equal(still.caption(Infinity), 'Today: white\u00a05 species, gold\u00a04. Worst case: white\u00a01, gold\u00a04.');
    assert.equal(final.lit, 8, 'the still shows future 8, the highest sea');
    const causes = final.white.filter(({ lost }) => lost).map(({ cell }) => ((final.wet.get(cell) ?? 0) > 0.5 ? 'sea' : (final.built.get(cell) ?? 0) > 0.5 ? 'town' : 'neither'));
    assert.deepEqual(causes.sort(), ['sea', 'town'], 'white loses one parcel to the sea and one to a town');
    assert.ok(final.gold.every(({ lost }) => !lost), 'gold loses no parcel');
}

export const checks = [checkReserves, checkFloodLevels, checkSocialGoodFigure, checkNoJumpAtTheEnd, checkStill];
