// Checks of the Energy Systems and Electricity Markets figure (lib/areas/energy.js). The storage
// schedule is held against an exact dynamic program, the bargained price against a search of the
// Nash product, the words of the figure against its drawing, and the dots on the line against
// their pace. Run by build-sector-figures.mjs and check-area-figure.mjs.

import assert from 'node:assert/strict';
import { GOLD, opening, pose } from '../../lib/sector-drawings.js';
import { randomizer } from '../../lib/sector-solvers.js';
import { DOT_GAP, DOT_SPEED, figure, HOURS, nashPrice, planStorage, shareSolar, solarDay } from '../../lib/areas/energy.js';

const sum = list => list.reduce((a, b) => a + b, 0);
const integer = (random, low, high) => low + Math.floor(random() * (high - low + 1));
const near = (a, b, gap, what) => assert.ok(Math.abs(a - b) <= gap, `${what}: ${a} should equal ${b}`);

/**
 * The least cost of a day by dynamic programming over whole units of charge, the amounts the
 * battery level gains or loses. Exact when the data come in whole units: in those units the
 * problem is a min-cost flow with integer data, so the LP has a whole-unit optimum too.
 */
function bestStorage({ surplus: a, deficit: b, price, feedIn, wear, capacity, charge, discharge, etaIn, etaOut }) {
    let next = new Float64Array(capacity + 1); // any level is fine at the end of the day
    for (let t = HOURS - 1; t >= 0; t--) {
        const now = new Float64Array(capacity + 1).fill(Infinity);
        const up = Math.floor(etaIn * Math.min(a[t], charge) + 1e-9), down = Math.floor(Math.min(b[t], discharge) / etaOut + 1e-9);
        for (let s = 0; s <= capacity; s++) {
            for (let k = -Math.min(down, s); k <= Math.min(up, capacity - s); k++) {
                const step = k >= 0 ? feedIn * k / etaIn : (price[t] - wear) * k * etaOut; // k < 0 earns money
                now[s] = Math.min(now[s], step + next[s + k]);
            }
        }
        next = now;
    }
    return next[0]; // the day starts with an empty band
}

/** A random day whose surplus, deficit, limits and capacity are whole units of charge. */
function unitDay(random, k) {
    const etaIn = [1, 0.95, 0.9][k % 3], etaOut = [1, 0.95, 0.92][Math.floor(k / 3) % 3];
    const midday = t => t >= 8 && t <= 16;
    const units = Array.from({ length: HOURS }, (_, t) =>
        (midday(t) && random() < 0.75 ? integer(random, 1, 12) : -integer(random, 0, midday(t) ? 5 : 10)));
    return {
        surplus: units.map(u => (u > 0 ? u / etaIn : 0)),
        deficit: units.map(u => (u < 0 ? -u * etaOut : 0)),
        capacity: integer(random, 5, 40),
        charge: integer(random, 3, 15) / etaIn,
        discharge: integer(random, 3, 15) * etaOut,
        price: Array.from({ length: HOURS }, () => 10 * integer(random, 8, 30)),
        feedIn: 10 * integer(random, 4, 10),
        wear: 10 * integer(random, 0, 5),
        etaIn,
        etaOut
    };
}

/** Throws unless a plan keeps every limit of its problem and its levels and value add up. */
function checkPlan(plan, { surplus, deficit, price, feedIn, wear, capacity, charge, discharge, etaIn, etaOut }) {
    let level = 0;
    for (let t = 0; t < HOURS; t++) {
        const c = plan.c[t], d = plan.d[t];
        assert.ok(c >= -1e-7 && c <= Math.min(surplus[t], charge) + 1e-7, `${c} kWh stored at ${t}:00`);
        assert.ok(d >= -1e-7 && d <= Math.min(deficit[t], discharge) + 1e-7, `${d} kWh delivered at ${t}:00`);
        level += etaIn * c - d / etaOut;
        assert.ok(level >= -1e-7 && level <= capacity + 1e-7, `level ${level} kWh at ${t}:00`);
        near(plan.soc[t], level, 1e-7, `level at ${t}:00`);
    }
    near(plan.value, sum(plan.c.map(c => feedIn * c)) - sum(plan.d.map((d, t) => (price[t] - wear) * d)), 1e-6, 'value of the plan');
}

/** The LP schedule costs what the dynamic program finds, with and without the tie-break. */
function checkStorage() {
    const random = randomizer(4242);
    for (let k = 0; k < 400; k++) {
        const problem = unitDay(random, k), best = bestStorage(problem);
        for (const plan of [planStorage({ ...problem, tie: 0 }), planStorage(problem)]) {
            assert.ok(plan, `day ${k}: no schedule`);
            near(plan.value, best, 1e-6, `day ${k}: cost of the schedule`);
            checkPlan(plan, problem);
        }
    }
}

/**
 * Rounds of the figure: plans keep their limits, the EVs are empty at midnight, and the evening
 * top is flat. Peak-price hours where the EVs deliver, but neither their rate nor the deficit
 * stops them, all keep the same draw, the highest of the evening.
 */
function checkFlatTop() {
    const random = randomizer(5);
    let shaved = 0;
    for (let k = 0; k < 200; k++) {
        const { plan, problem, evening } = pose(solarDay, random), { deficit, price, discharge } = problem;
        checkPlan(plan, problem);
        near(plan.soc[HOURS - 1], 0, 1e-6, 'charge left at midnight');
        const peakHours = [...Array(HOURS).keys()].filter(t => price[t] === evening);
        const top = Math.max(...peakHours.map(t => deficit[t] - plan.d[t]));
        for (const t of peakHours) {
            const d = plan.d[t];
            if (d < 1e-7 || d > Math.min(deficit[t], discharge) - 1e-7) continue;
            near(deficit[t] - d, top, 1e-6, `round ${k}: draw at ${t}:00 under the flat top`);
            shaved++;
        }
    }
    assert.ok(shaved > 200, `only ${shaved} shaved peak hours in 200 rounds`);
}

/** The bargained price splits the joint gain equally and maximizes the Nash product. */
function checkBargain() {
    const random = randomizer(6);
    for (let k = 0; k < 200; k++) {
        const day = pose(solarDay, random), { plan, problem, offer, gain } = day, { price, feedIn, wear } = problem;
        const stored = sum(plan.c), delivered = sum(plan.d), worth = sum(plan.d.map((d, t) => price[t] * d));
        const homes = p => worth - p * delivered, owners = p => p * delivered - feedIn * stored - wear * delivered;
        const low = (feedIn * stored + wear * delivered) / delivered, high = worth / delivered; // the two break-even prices
        assert.ok(low < offer && offer < high, `round ${k}: ₩${offer} is not between ₩${low} and ₩${high}`);
        near(homes(offer), owners(offer), 1e-6, `round ${k}: the two gains`);
        near(homes(offer) + owners(offer), -plan.value, 1e-6, `round ${k}: the joint gain`);
        near(gain, -plan.value, 1e-9, `round ${k}: the joint gain of the round`);
        // The generalized Nash product, with bargaining power `power` for the homes, by direct search.
        for (const power of [0.5, 0.25, 0.8]) {
            const product = p => Math.max(0, homes(p)) ** power * Math.max(0, owners(p)) ** (1 - power);
            const found = nashPrice({ stored, delivered, worth, feedIn, wear }, power);
            if (power === 0.5) near(found, offer, 1e-9, `round ${k}: the price of the round`);
            for (let i = 0; i <= 2000; i++) {
                const p = low + (high - low) * i / 2000;
                assert.ok(product(p) <= product(found) * (1 + 1e-9), `round ${k}: ₩${p} gives a larger Nash product than ₩${found}`);
            }
        }
        // A feasible but worse schedule, with less room in the EVs, has a smaller best Nash product
        // (equal when the room was not used up).
        const worse = planStorage({ ...problem, capacity: 0.7 * problem.capacity });
        assert.ok((-worse.value / 2) ** 2 <= (gain / 2) ** 2 * (1 + 1e-9), `round ${k}: a smaller fleet gains more`);
    }
}

const amounts = text => [...text.matchAll(/₩([\d,]+)/g)].map(m => Number(m[1].replaceAll(',', '')));
const count = (markup, pattern) => (markup.match(pattern) ?? []).length;
const HOUSE = /<path d="M[\d. L]+Z"[^>]*fill="#3d5285" stroke="#fff"/g, BATTERY = /<rect [^>]*width="24" height="11"/g;
const curve = (markup, color, width) => {
    const found = new RegExp(`<path d="M([^"]+)" fill="none" stroke="${color}" stroke-width="${width}"`).exec(markup);
    assert.ok(found, `no curve in ${color}, ${width} wide`);
    return found[1].split('L').map(p => p.split(' ').map(Number));
};

/** The captions and the alt text agree with each other and with the drawing, in 30 rounds. */
function checkEnergyFigure() {
    for (let seed = 1; seed <= 30; seed++) {
        const scene = pose(shareSolar, randomizer(seed)), finished = scene.draw(Infinity), { alt, backdrop } = scene;
        const times = Array.from({ length: Math.floor(scene.seconds / 0.05) + 1 }, (_, i) => i * 0.05);
        const captions = [...new Set([...times.map(t => scene.caption(t)), scene.caption(Infinity)])];
        assert.equal(captions.length, 4, `seed ${seed}: four captions in turn`);
        const [mist, gold, nash, last] = captions;

        // Counts: houses, panels and EVs, as drawn and as said.
        const homes = count(backdrop, HOUSE), panels = count(finished, /stroke="#3d5285" stroke-width="6.5"/g), cars = count(backdrop, /h11l5.5 6.5z/g);
        assert.equal(count(finished, BATTERY), cars, `seed ${seed}: a battery over every EV`);
        assert.deepEqual(mist.match(/\d+/g).map(Number), [homes, panels], `seed ${seed}: ${mist}`);
        assert.deepEqual(alt.match(/in (\d+) homes, (\d+) with rooftop solar, and (\d+) electric/).slice(1).map(Number), [homes, panels, cars]);
        assert.equal(Number(gold.match(/(\d+) parked EVs/)[1]), cars, `seed ${seed}: ${gold}`);

        // Prices: the bargain lies between the feed-in price and the grid's evening price.
        const [feedIn] = amounts(gold), [offer, grid] = amounts(nash);
        assert.ok(feedIn < offer && offer < grid, `seed ${seed}: ${gold} ${nash}`);

        // The split: two equal tags, which add up to the joint gain in the caption and the alt text.
        const tags = amounts(finished), [joint] = amounts(last);
        assert.equal(tags.length, 2, `seed ${seed}: two gold tags`);
        assert.equal(tags[0], tags[1], `seed ${seed}: equal tags`);
        assert.equal(2 * tags[0], joint, `seed ${seed}: the tags add up to ${last}`);
        assert.deepEqual(amounts(alt), [feedIn, offer, grid, joint, tags[0], tags[0]], `seed ${seed}: amounts in the alt text`);

        // The peak: the percent comes from the two kW numbers of the alt text, and the drawn tops agree.
        const [before, after] = alt.match(/from ([\d.]+) to ([\d.]+) kW/).slice(1).map(Number);
        assert.equal(Number(last.match(/(\d+)%/)[1]), Math.round(100 * (1 - after / before)), `seed ${seed}: ${last}`);
        const zero = Number(/<path d="M52 ([\d.]+)H456"/.exec(backdrop)[1]);
        const top = points => Math.max(...points.slice(17).map(([, y]) => zero - y)); // hours 17 to 23
        const mistCurve = curve(backdrop, '#b4c0db', 1.6), goldCurve = curve(finished, GOLD, 2.6);
        assert.ok(mistCurve.length === HOURS && goldCurve.length === HOURS, `seed ${seed}: 24 hours in each curve`);
        near(top(goldCurve) / top(mistCurve), after / before, 0.05 / before * (1 + after / before) + 0.003, `seed ${seed}: drawn evening tops`);

        // One time axis: the sun stands over the chart's cursor. The EVs hold equal shares of their bands.
        let together = 0;
        for (const time of times) {
            const markup = scene.draw(time);
            const sun = /<circle cx="([\d.]+)" cy="[\d.]+" r="8.5"/.exec(markup), cursor = /<path d="M([\d.]+) 148V232"/.exec(markup);
            if (sun) {
                assert.ok(cursor, `seed ${seed}: a sun without a cursor at ${time} s`);
                near(Number(sun[1]), Number(cursor[1]), 0.011, `seed ${seed}: sun and cursor at ${time} s`);
                together++;
            }
            const fills = [...markup.matchAll(/<rect [^>]*width="([\d.]+)" height="6.6" rx="1" fill="#f4ae33"/g)].map(m => Number(m[1]));
            assert.ok(fills.length === 0 || fills.length === cars, `seed ${seed}: some batteries without their share at ${time} s`);
            fills.forEach(w => near(w, fills[0], 0.011, `seed ${seed}: battery shares at ${time} s`));
        }
        assert.ok(together > 40, `seed ${seed}: the sun is up for only ${together} of the times`);
        assert.ok(!scene.draw(0).includes(GOLD), `seed ${seed}: gold before the EVs act`);
    }
}

/**
 * The dots on the line glide. In a quarter second they move a fifth to two fifths of the gap
 * between them, so frames a quarter second apart show them moving forward, neither jumping nor
 * sliding backward. Every run of dots sits at x = ±speed × time (modulo the gap), so the dots line
 * up across the stretches of the line and nothing jumps where one stretch meets the next. Gold
 * dots, the EVs' power, run only beyond the last house.
 */
function checkDots() {
    const step = DOT_SPEED / 4;
    assert.ok(step >= DOT_GAP / 5 && step <= 0.4 * DOT_GAP, `dots move ${step} units a quarter second, ${DOT_GAP} units apart`);
    const off = (a, b) => Math.abs((((a - b) % DOT_GAP) + 1.5 * DOT_GAP) % DOT_GAP - DOT_GAP / 2); // distance modulo the gap
    for (let seed = 1; seed <= 5; seed++) {
        const scene = pose(shareSolar, randomizer(seed));
        for (let time = 0; time < 8.8; time += 0.1) {
            const runs = [...scene.draw(time).matchAll(/<path d="M([\d.]+) 135H([\d.]+)" fill="none" stroke="([^"]+)"[^>]*stroke-dasharray="0 ([\d.]+)" stroke-dashoffset="([\d.]+)"/g)]
                .map(([, x0, x1, color, gap, offset]) => ({ x0: +x0, x1: +x1, color, gap: +gap, dot: +x0 - +offset }));
            assert.ok(runs.length, `seed ${seed}: no dots at ${time.toFixed(1)} s`);
            for (const { gap, dot } of runs) {
                assert.equal(gap, DOT_GAP);
                const moved = DOT_SPEED * time;
                assert.ok(Math.min(off(dot, moved), off(dot, -moved)) < 0.03, `seed ${seed}: dots out of step at ${time.toFixed(1)} s`);
            }
            const gold = runs.filter(run => run.color === GOLD), white = runs.filter(run => run.color !== GOLD);
            if (gold.length && white.length) {
                assert.ok(Math.min(...gold.map(run => run.x0)) >= Math.max(...white.map(run => run.x1)) - 0.01, `seed ${seed}: gold dots among the homes`);
            }
        }
    }
}

/** The still: its numbers, and facts of its drawing: two equal tags, 8 houses, 3 EVs. */
function checkStill() {
    const scene = opening(figure), finished = scene.draw(Infinity);
    assert.equal(scene.caption(Infinity), 'The evening peak falls 59%. Homes and EV owners split ₩3,162 equally.');
    assert.deepEqual([...finished.matchAll(/>([^<]*₩[^<]*)</g)].map(m => m[1]), ['+₩1,581', '+₩1,581'], 'the tags of the still');
    assert.equal(count(scene.backdrop, HOUSE), 8, 'houses in the still');
    assert.equal(count(finished, BATTERY), 3, 'EVs in the still');
}

export const checks = [checkStorage, checkFlatTop, checkBargain, checkEnergyFigure, checkDots, checkStill];
