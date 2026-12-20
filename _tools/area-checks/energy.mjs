// Checks of the Energy Systems and Electricity Markets figure (lib/areas/energy.js). The storage
// schedule is held against an exact dynamic program, the bargained price against a search of the
// Nash product, the words of the figure against its drawing and its round, and the dots on the
// line against their pace and the direction of the power. Run by build-sector-figures.mjs and
// check-area-figure.mjs.

import assert from 'node:assert/strict';
import { GOLD, opening, pose } from '../../lib/sector-drawings.js';
import { randomizer } from '../../lib/sector-solvers.js';
import { DOT_GAP, DOT_SPEED, figure, HOURS, nashPrice, planStorage, shareSolar, solarDay, TIE } from '../../lib/areas/energy.js';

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
        // A feasible but worse schedule, with less room in the EVs, gains no more (as much when the
        // room was not used up), so its best Nash product (G/2)² is no larger. The tie-break may trade
        // up to TIE won per kW for a flatter schedule, and the highest feed-in and the highest draw of
        // each price tier it flattens are at most the largest surplus and the largest deficit.
        const worse = planStorage({ ...problem, capacity: 0.7 * problem.capacity });
        const flatness = Math.max(...problem.surplus) + new Set(problem.price).size * Math.max(...problem.deficit);
        assert.ok(-worse.value <= gain + TIE * flatness + 1e-6, `round ${k}: a smaller fleet gains more`);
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

/** The captions, the alt text and the drawing agree with each other and with the solved round, in 30 rounds. */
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

        // The same round, solved: the tags split its gain, and the words show its prices and energy.
        const day = pose(solarDay, randomizer(seed)); // shareSolar draws nothing else at random
        assert.deepEqual([day.homes.length, day.cars.length], [homes, cars], `seed ${seed}: not the same round`);
        assert.equal(tags[0], Math.round(day.gain / 2), `seed ${seed}: the tags split the gain of the round`);
        assert.deepEqual([feedIn, offer, grid], [day.feedIn, Math.round(day.offer), day.evening], `seed ${seed}: the prices of the round`);
        assert.deepEqual(alt.match(/buy ([\d.]+) kWh .* sell ([\d.]+) kWh/).slice(1), [day.stored, day.delivered].map(v => v.toFixed(1)), `seed ${seed}: the energy of the round`);
        assert.deepEqual([before, after], [day.peakBefore, day.peakAfter].map(v => Number(v.toFixed(1))), `seed ${seed}: the peaks of the round`);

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

/** An hourly series at clock time h, as the figure plays it: linear between the middles of the hours. */
const at = (list, h) => {
    const u = Math.min(Math.max(h - 0.5, 0), HOURS - 1), i = Math.min(Math.floor(u), HOURS - 2);
    return list[i] + (u - i) * (list[i + 1] - list[i]);
};

/**
 * The power on each stretch of the line at clock time h, in kW, positive to the right: what all
 * of the line to its right takes in. Stretch i ends at house i, and the last ones end at the EVs,
 * which take in their charge in proportion to their bands.
 */
function lineFlows({ homes, cars, plan }, h) {
    const charging = at(plan.c, h) - at(plan.d, h), band = sum(cars.map(car => car.band));
    const homesFrom = i => sum(homes.slice(i).map(home => at(home.load, h) - at(home.solar, h)));
    return [...homes.map((_, i) => homesFrom(i) + charging), ...cars.map((_, k) => charging * sum(cars.slice(k).map(car => car.band)) / band)];
}

/** The runs of dots in a frame: where each starts and ends, its color and gap, and where its dots sit (modulo the gap). */
const dotRuns = markup => [...markup.matchAll(/<path d="M([\d.]+) 135H([\d.]+)" fill="none" stroke="([^"]+)"[^>]*stroke-dasharray="0 ([\d.]+)" stroke-dashoffset="([\d.]+)"/g)]
    .map(([, x0, x1, color, gap, offset]) => ({ x0: +x0, x1: +x1, color, gap: +gap, dot: +x0 - +offset }));

/** Where the houses (top 128) or the EVs (top 126) meet the line, left to right. */
const drops = (backdrop, top) => [...backdrop.matchAll(new RegExp(`M([\\d.]+) ${top}V135`, 'g'))].map(m => Number(m[1]));

/** The clock hour under the chart's cursor, or null when there is no cursor. */
const clockOf = markup => {
    const cursor = /<path d="M([\d.]+) 148V232"/.exec(markup);
    return cursor ? (Number(cursor[1]) - 52) * HOURS / 404 : null;
};

/**
 * The dots on the line glide in the direction of the power. In a quarter second they move a fifth
 * to two fifths of the gap between them, so frames a quarter second apart show them moving
 * forward, neither jumping nor sliding backward. From each frame to the next, 0.02 s later, every
 * run of dots must advance with the sign of its stretch's flow, worked out here from the round:
 * right where the power goes right. At night only the grid supplies the homes, so every dot moves
 * right. Every run sits at x = ±speed × time (modulo the gap), so the dots line up across the
 * stretches. When the EVs' power is drawn, gold, it runs from the last house to every EV, and only there.
 */
function checkDots() {
    const step = DOT_SPEED / 4;
    assert.ok(step >= DOT_GAP / 5 && step <= 0.4 * DOT_GAP, `dots move ${step} units a quarter second, ${DOT_GAP} units apart`);
    const wrap = v => ((v % DOT_GAP) + 1.5 * DOT_GAP) % DOT_GAP - DOT_GAP / 2; // a distance modulo the gap, within half a gap
    const lag = 0.02, sure = 0.1; // seconds from one frame to the next; kW of flow whose direction is sure
    const tally = { right: 0, left: 0, night: 0 };
    for (let seed = 1; seed <= 5; seed++) {
        const scene = pose(shareSolar, randomizer(seed)), day = pose(solarDay, randomizer(seed)); // the same round
        const houses = drops(scene.backdrop, 128), cars = drops(scene.backdrop, 126), ends = [...houses, ...cars];
        assert.deepEqual([houses.length, cars.length], [day.homes.length, day.cars.length], `seed ${seed}: not the same round`);
        const lot = cars.map((x, k) => [k ? cars[k - 1] : houses.at(-1), x]); // the stretches of the EVs' power
        let before = null; // the frame lag seconds earlier: its time, clock and runs of dots
        for (let n = 0; n * lag < 8.7; n++) {
            const time = n * lag, markup = scene.draw(time), runs = dotRuns(markup), h = clockOf(markup), when = ` at ${time.toFixed(2)} s`;
            assert.ok(runs.length, `seed ${seed}: no dots${when}`);
            const gold = runs.filter(run => run.color === GOLD).map(run => [run.x0, run.x1]);
            if (gold.length) assert.deepEqual(gold, lot, `seed ${seed}: the EVs' power does not reach every EV${when}`);
            for (const run of runs) {
                const i = ends.indexOf(run.x1);
                assert.ok(run.gap === DOT_GAP && i >= 0 && (run.color === GOLD) === (i >= houses.length), `seed ${seed}: dots on a stretch ending at ${run.x1}${when}`);
            }
            const flows = before && before.h !== null && h !== null ? [lineFlows(day, before.h), lineFlows(day, h)] : null;
            for (const run of before ? before.runs : []) {
                const i = ends.indexOf(run.x1), moved = DOT_SPEED * before.time;
                const twin = runs.find(other => other.x0 === run.x0 && other.x1 === run.x1), advance = twin && wrap(twin.dot - run.dot);
                if (twin && before.h !== null && before.h < 5) { // no sun, and the EVs are empty
                    assert.ok(Math.abs(advance - DOT_SPEED * lag) < 0.03, `seed ${seed}: at night the dots before x = ${run.x1} move ${advance.toFixed(2)} units in ${lag} s${when}`);
                    tally.night++;
                }
                const [then, now] = flows ? flows.map(list => list[i]) : [0, 0];
                if (!twin || Math.abs(then) < sure || Math.abs(now) < sure || Math.sign(then) !== Math.sign(now)) {
                    // No sure direction: the dots must still line up with one of the two.
                    assert.ok(Math.min(Math.abs(wrap(run.dot - moved)), Math.abs(wrap(run.dot + moved))) < 0.03, `seed ${seed}: dots out of step${when}`);
                    continue;
                }
                const way = Math.sign(now);
                assert.ok(Math.abs(advance - way * DOT_SPEED * lag) < 0.03,
                    `seed ${seed}: the dots before x = ${run.x1} move ${advance.toFixed(2)} units in ${lag} s, but the power moves ${way > 0 ? 'right' : 'left'}${when}`);
                assert.ok(Math.abs(wrap(run.dot - way * moved)) < 0.03, `seed ${seed}: dots out of step${when}`);
                tally[way > 0 ? 'right' : 'left']++;
            }
            before = { time, h, runs };
        }
    }
    assert.ok(tally.right > 6000 && tally.left > 3000 && tally.night > 1000, `too few runs of dots checked: ${JSON.stringify(tally)}`);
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
