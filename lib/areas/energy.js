// Energy Systems and Electricity Markets: a neighborhood shares its rooftop solar over one day.
// A few EVs parked nearby store the midday surplus and sell it back to the homes later, at a
// price set by Nash bargaining between the homes and the EV owners.
//
// Follows Melendez, Das and Kwon (2020), "A Nash-bargaining model for trading of electricity
// between aggregations of peers": two aggregations, homes and EVs, plan their joint operation
// first, and then a Nash bargain sets the contract. Utility is transferable, so the bargain
// splits the joint saving (Proposition 1). Of the many contracts that give the same saving, the
// figure shows one: the EV owners buy the surplus at the feed-in price and sell energy back at
// one bargained price per kWh.
//
// Simplified on purpose, for one clear picture:
//   - the homes have rooftop solar and pool their power, and they do not schedule loads (in the
//     paper they have no panels and shift deferrable loads instead);
//   - the EVs stay parked all day and store only the homes' surplus, never power from the grid
//     (in the paper they charge from the network at a workplace lot);
//   - one day with a time-of-use tariff, instead of hourly market prices in many scenarios;
//   - the EVs act as one battery, with fixed bands, efficiency and wear.
// Homes, weather, cars and prices are simulated.

import { BLUE, clamp, dot, element, GOLD, integer, label, MIST, polygon, short, smooth, steady, stroke, sum, through, WHITE, won } from '../sector-drawings.js';
import { linearProgram } from '../sector-solvers.js';

export const HOURS = 24;

/* ---------------------------------------- One day: homes, clouds, EVs and prices */

const SUNRISE = 6, SUNSET = 19;

/** Clear-sky output in kW per kWp of panels at clock time h: 5.2 kWh per kWp over the day. */
export const clearSky = h => (h <= SUNRISE || h >= SUNSET ? 0 : 0.72 * Math.sin(Math.PI * (h - SUNRISE) / (SUNSET - SUNRISE)) ** 1.5);

/** Energy in each hour, in kWh: the mean of a curve in kW at the middle of each quarter hour. */
const hourly = curve => Array.from({ length: HOURS }, (_, t) => sum([0.125, 0.375, 0.625, 0.875].map(q => curve(t + q))) / 4);

/** Prices in won per kWh: night, day and evening, and the feed-in price the grid pays at any hour. */
export function tariff(random) {
    const evening = 10 * integer(random, 21, 28), day = 10 * integer(random, 14, 17), night = 10 * integer(random, 10, 12);
    const feedIn = 10 * integer(random, 6, 9);
    const price = Array.from({ length: HOURS }, (_, t) => (t >= 17 && t < 23 ? evening : t >= 7 && t < 17 ? day : night));
    return { price, feedIn, evening };
}

/**
 * 6 to 10 homes under 0 to 3 passing clouds, the same for all of them. A summer day with air
 * conditioning: 12.5 to 18.9 kWh per home. Loads and solar output in kWh per hour.
 */
export function neighborhood(random) {
    const count = integer(random, 6, 10);
    const clouds = Array.from({ length: integer(random, 0, 3) }, () => ({
        at: 9 + 7.5 * random(), // the hour when it covers the sun
        width: 0.5 + 0.7 * random(), // hours
        depth: 0.35 + 0.5 * random() // the share of sunlight it blocks at its center
    }));
    const shade = h => clouds.reduce((v, { at, width, depth }) => v * (1 - depth * Math.exp(-(((h - at) / width) ** 2) / 2)), 1);
    const sun = hourly(h => clearSky(h) * shade(h));
    const homes = Array.from({ length: count }, () => {
        const panel = random() < 0.62 ? integer(random, 3, 6) : 0; // kWp
        const base = 0.22 + 0.2 * random(), morning = 0.35 + 0.6 * random(), evening = 0.7 + 1.1 * random();
        const home = random() < 0.4 ? 0.15 + 0.3 * random() : 0; // someone at home during the day
        const am = 7 + random(), pm = 19 + 1.5 * random(), spread = 1.4 + 0.8 * random();
        const load = hourly(h => base + morning * Math.exp(-(((h - am) / 0.9) ** 2) / 2)
            + evening * Math.exp(-(((h - pm) / spread) ** 2) / 2) + (h > 9 && h < 17 ? home : 0))
            .map(v => v * (0.92 + 0.16 * random()));
        return { panel, load, solar: sun.map(v => v * panel) };
    });
    return { homes, clouds };
}

/** 2 or 3 parked EVs, each with a band of 16 to 30 kWh that it can trade above its owner's reserve. */
export function fleet(random) {
    return Array.from({ length: integer(random, 2, 3) }, () => ({ band: 2 * integer(random, 8, 15) }));
}

/* ---------------------------------------- The schedule: a small LP */

/** The tie-break of the schedule, in won per kW: far below the ₩10 steps between prices. */
export const TIE = 0.01;

/**
 * The cheapest day for the EVs, which act as one battery of `capacity` kWh. They store at most
 * `charge` kWh an hour from the pooled surplus and deliver at most `discharge` kWh an hour into
 * the pooled deficit, losing energy both ways, and never trade with the grid. The cost is the
 * grid cost plus wear: Σ feedIn c_t − Σ (price_t − wear) d_t.
 *
 * Many schedules cost the same: charging is equally cheap at every surplus hour, discharging
 * equally valuable within a price tier. A tie of `tie` won per kW on the highest feed-in and on
 * the highest draw of each tier picks the flattest of them. Prices differ in steps of ₩10, so the
 * tie never trades money for flatness.
 *
 * Returns the energy stored (c) and delivered (d) in each hour, the level at the end of each hour
 * (soc) and the value of the plan, or null if the solver fails.
 */
export function planStorage({ surplus, deficit, price, feedIn, wear, capacity, charge, discharge, etaIn, etaOut, tie = TIE }) {
    const none = () => Array(HOURS).fill(0);
    const first = surplus.findIndex(v => v > 1e-9);
    if (first < 0) return { c: none(), d: none(), soc: none(), value: 0 };
    const stores = [], delivers = [];
    for (let t = first; t < HOURS; t++) {
        if (surplus[t] > 1e-9) stores.push(t);
        else if (deficit[t] > 1e-9 && price[t] > wear) delivers.push(t);
    }
    // Variables: c_t, then z_t = U_t − d_t (so that every cost is positive), the highest feed-in S,
    // and the highest draw E_k of each price tier. A single highest draw would often fall at 23:00,
    // where delivering does not pay, and would leave the evening's shape to chance.
    const tiers = [...new Set(delivers.map(t => price[t]))];
    const most = delivers.map(t => Math.min(deficit[t], discharge)); // U_t
    const z = k => stores.length + k, highestFeedIn = stores.length + delivers.length;
    const highestDraw = t => highestFeedIn + 1 + tiers.indexOf(price[t]), n = highestFeedIn + 1 + tiers.length;
    const program = linearProgram([...stores.map(() => feedIn), ...delivers.map(t => price[t] - wear), tie, ...tiers.map(() => tie)]);
    const row = entries => { const r = Array(n).fill(0); for (const [i, v] of entries) r[i] = v; return r; };
    stores.forEach((t, i) => program.add(row([[i, 1]]), Math.min(surplus[t], charge)));
    most.forEach((u, k) => program.add(row([[z(k), 1]]), u));
    stores.forEach((t, i) => program.add(row([[i, -1], [highestFeedIn, -1]]), -surplus[t]));
    delivers.forEach((t, k) => program.add(row([[z(k), 1], [highestDraw(t), -1]]), most[k] - deficit[t]));
    // The level, Σ etaIn c_t + Σ z_t / etaOut − owed, stays within [0, capacity]. It rises only in
    // surplus hours and falls only in deficit hours, so one row after each of them is enough.
    const running = Array(n).fill(0);
    let owed = 0; // Σ U_t / etaOut so far: the most the deficit hours could have taken
    for (let t = first; t < HOURS; t++) {
        const i = stores.indexOf(t), k = delivers.indexOf(t);
        if (i >= 0) {
            running[i] = etaIn;
            program.add([...running], capacity + owed);
        } else if (k >= 0) {
            running[z(k)] = 1 / etaOut;
            owed += most[k] / etaOut;
            program.add(running.map(v => -v), -owed);
        }
    }
    const found = program.solve();
    if (!found) return null;
    const c = none(), d = none();
    stores.forEach((t, i) => { c[t] = found.x[i]; });
    delivers.forEach((t, k) => { d[t] = most[k] - found.x[z(k)]; });
    let level = 0;
    const soc = c.map((v, t) => (level += etaIn * v - d[t] / etaOut));
    return { c, d, soc, value: sum(c.map((v, t) => feedIn * v - (price[t] - wear) * d[t])) };
}

/* ---------------------------------------- The price: a Nash bargain */

/**
 * The price per kWh at which the EV owners sell `delivered` kWh to the homes, after buying
 * `stored` kWh of their surplus at the feed-in price. `worth` is what the delivered energy would
 * cost from the grid. At a price π the homes gain worth − π·delivered, and the owners gain
 * π·delivered − feedIn·stored − wear·delivered. This price maximizes the Nash product of the two
 * gains, each raised to its side's power; `power` is the homes' share. With equal power, it lies
 * halfway between the two break-even prices and splits the joint gain equally.
 */
export function nashPrice({ stored, delivered, worth, feedIn, wear }, power = 0.5) {
    const homesBreakEven = worth / delivered, ownersBreakEven = (feedIn * stored + wear * delivered) / delivered;
    return (1 - power) * homesBreakEven + power * ownersBreakEven;
}

/* ---------------------------------------- One round */

const WEAR = 40, EFFICIENCY = 0.95, FILL_HOURS = 3; // won per kWh delivered; each way; an EV fills or empties its band in 3 hours

/** The highest draw of the evening, 17:00 to midnight, in kW. */
const eveningPeak = list => Math.max(...list.slice(17));

/**
 * One random day, solved: the pooled exchange with the grid without and with the EVs, their
 * schedule and the bargained price. Null when the day makes no clear picture: little midday
 * surplus, little energy moved, an evening peak that barely falls or vanishes, or a small gain.
 */
export function solarDay(random) {
    const { homes, clouds } = neighborhood(random), cars = fleet(random), { price, feedIn, evening } = tariff(random);
    const load = Array.from({ length: HOURS }, (_, t) => sum(homes.map(home => home.load[t])));
    const solar = Array.from({ length: HOURS }, (_, t) => sum(homes.map(home => home.solar[t])));
    const net = load.map((v, t) => v - solar[t]); // what the homes buy (positive) or sell, sharing among themselves
    const surplus = net.map(v => Math.max(0, -v)), deficit = net.map(v => Math.max(0, v));
    if (Math.max(...surplus) < 3) return null;
    const capacity = sum(cars.map(car => car.band)), rate = capacity / FILL_HOURS;
    const problem = { surplus, deficit, price, feedIn, wear: WEAR, capacity, charge: rate, discharge: rate, etaIn: EFFICIENCY, etaOut: EFFICIENCY };
    const plan = planStorage(problem);
    if (!plan) return null;
    const after = net.map((v, t) => v + plan.c[t] - plan.d[t]);
    const stored = sum(plan.c), delivered = sum(plan.d), gain = -plan.value;
    const peakBefore = eveningPeak(net), peakAfter = eveningPeak(after);
    if (delivered < 12 || peakAfter > 0.65 * peakBefore || peakAfter < 1 || gain < 600) return null;
    const worth = sum(plan.d.map((d, t) => price[t] * d));
    const offer = nashPrice({ stored, delivered, worth, feedIn, wear: WEAR });
    return { homes, clouds, cars, price, feedIn, evening, problem, plan, net, after, stored, delivered, gain, offer, peakBefore, peakAfter };
}

/* ---------------------------------------- The drawing */

/** One time axis for the sky and the chart: x of clock hour h in [0, 24]. */
const X = h => 52 + 404 * h / HOURS;
const sunY = h => 80 - 62 * Math.sin(Math.PI * clamp((h - SUNRISE) / (SUNSET - SUNRISE)));
const STREET = 128, LINE = 135, CHART = { top: 150, bottom: 232 }, LOT = { left: 362, right: 472 };
// Dots on the line glide 5 units every quarter second, about a third of the gap between them,
// so that they never seem to jump or to slide backward.
export const DOT_SPEED = 20, DOT_GAP = 14; // units per second, units
const FAINT = 0.05; // kW: a stretch that carries less draws no dots

/** An hourly series at clock time h: linear between the middles of hours, flat at the ends. */
const at = (list, h) => {
    const u = clamp(h - 0.5, 0, HOURS - 1), i = Math.min(Math.floor(u), HOURS - 2);
    return list[i] + (u - i) * (list[i + 1] - list[i]);
};

/** The charge level at clock time h, linear within each hour. */
const levelAt = (soc, h) => {
    const i = Math.floor(clamp(h, 0, HOURS - 1e-9)), start = i ? soc[i - 1] : 0;
    return start + (clamp(h, 0, HOURS) - i) * (soc[i] - start);
};

const clockLabel = h => {
    const hour = Math.floor(h) % HOURS;
    return hour === 0 ? 'midnight' : hour === 12 ? 'noon' : `${hour % 12} ${hour < 12 ? 'am' : 'pm'}`;
};

/** A cloud of size s with its center at (x, y): three arcs over a flat bottom. */
const cloud = ([x, y], s, opacity) => element('path', {
    d: `M${short(x - 15 * s)} ${short(y + 6 * s)}a${short(6 * s)} ${short(6 * s)} 0 0 1 ${short(4 * s)} ${short(-10.5 * s)}`
        + `a${short(9 * s)} ${short(9 * s)} 0 0 1 ${short(16.5 * s)} ${short(-2.5 * s)}a${short(6.5 * s)} ${short(6.5 * s)} 0 0 1 ${short(10 * s)} ${short(13 * s)}Z`,
    fill: MIST,
    opacity
});

const pylon = stroke('M12 128L21 70L30 128M14.5 112H27.5M16.5 98H25.5M21 70V64M9 80H33M12 88H30M15 112L26 98M27 112L16 98', WHITE, 1.4);

/** Heights of a house of width w: the tops of its walls and its roof peak. */
const roofOf = w => ({ top: STREET - 0.7 * w, peak: STREET - 1.12 * w });

/** A house of width w on the street at x, with eaves 3 units outside its walls. */
function house(x, w) {
    const { top, peak } = roofOf(w), half = w / 2;
    return polygon([[x - half, STREET], [x - half, top], [x - half - 3, top], [x, peak], [x + half + 3, top], [x + half, top], [x + half, STREET]],
        { fill: BLUE, stroke: WHITE, 'stroke-width': 1.5 });
}

/** A panel along the sunny slope of the roof, lit by `glow`, its output as a share of its clear-sky best. */
function panel(x, w, glow) {
    const { top, peak } = roofOf(w), reach = w / 2 + 3;
    const point = s => [x + s * reach + 1.6, peak + s * (top - peak) - 2.6];
    const d = through([point(0.12), point(0.86)]);
    return stroke(d, BLUE, 6.5) + stroke(d, glow > 0 ? WHITE : MIST, 4, { opacity: 0.35 + 0.65 * glow });
}

/** A window that brightens with the home's load. */
const windowOf = (x, w, light) => element('rect', {
    x: x - 0.17 * w, y: STREET - 0.48 * w, width: 0.34 * w, height: 0.24 * w, rx: 1, fill: WHITE, opacity: 0.12 + 0.88 * light
});

/** A parked EV seen from the side, as the street is seen from the front. */
function car(x, length) {
    const edge = { fill: BLUE, stroke: WHITE, 'stroke-width': 1.5 };
    return element('path', { d: `M${short(x - 10)} 117l4.5 -6.5h11l5.5 6.5z`, ...edge, 'stroke-linejoin': 'round' })
        + element('rect', { x: x - length / 2, y: 117, width: length, height: 8, rx: 3, ...edge })
        + dot([x - 9, 125.4], 3.2, BLUE, edge) + dot([x + 9, 125.4], 3.2, BLUE, edge);
}

/** The battery over an EV: gold is the share of its band that it holds for the homes. */
function battery(x, part) {
    return element('rect', { x: x - 12, y: 94.5, width: 24, height: 11, rx: 2.5, fill: BLUE, stroke: WHITE, 'stroke-width': 1.5 })
        + element('rect', { x: x + 12.5, y: 97.5, width: 2.5, height: 5, rx: 1, fill: WHITE })
        + (part > 0.01 ? element('rect', { x: x - 9.8, y: 96.7, width: 19.6 * part, height: 6.6, rx: 1, fill: GOLD }) : '');
}

/** A gain over its side of the bargain, like the payment tags of the vendor scene. */
const tag = ([x, y], text) => stroke(`M${short(x)} ${y + 6}V${y + 14}`, GOLD, 2)
    + label([x, y + 5], text, { fill: '#1f2b4d', stroke: GOLD, 'stroke-width': 8, 'stroke-linejoin': 'round', 'paint-order': 'stroke' });

/* ---------------------------------------- The scene */

const START = 0.4, END = 8.8, SECONDS = 10.2;

/** The clock at `time`: the night passes in 15% of the run, 6:00 to 22:00 steadily in 75%, the rest in 10%. */
function clockAt(time) {
    const s = steady(time, START, END - START);
    if (s < 0.15) return 6 * s / 0.15;
    if (s < 0.9) return 6 + 16 * (s - 0.15) / 0.75;
    return 22 + 2 * (s - 0.9) / 0.1;
}

/**
 * A day in a neighborhood with rooftop solar. The chart under the street shows what the homes
 * buy from the grid and sell to it, without the EVs (mist) and with them (gold), on the same time
 * axis as the sun. Dots carry the power along the line; the link to the EV lot is gold.
 */
export function shareSolar(random) {
    const day = solarDay(random);
    if (!day) return null;
    const { homes, clouds, cars, net, after, plan, feedIn, evening, offer, gain, stored, delivered } = day;
    const panels = homes.filter(home => home.panel).length, band = sum(cars.map(c => c.band));

    // Houses spread over the street; the EVs park in a lot at its right end.
    const slot = (LOT.left - 8 - 42) / homes.length, w = Math.min(34, slot - 7);
    const xs = homes.map((_, i) => 42 + slot * (i + 0.5));
    const spacing = (LOT.right - LOT.left) / cars.length, carX = cars.map((_, k) => LOT.left + spacing * (k + 0.5));

    // The chart: what the homes buy (up) or sell (down), in kW.
    const high = Math.max(1, ...net, ...after), low = Math.max(1, ...net.map(v => -v));
    const scale = (CHART.bottom - CHART.top) / (high + low), zero = CHART.top + high * scale, Y = v => zero - v * scale;
    const mistLine = net.map((v, t) => [X(t + 0.5), Y(v)]), goldLine = after.map((v, t) => [X(t + 0.5), Y(v)]);

    /**
     * The line is a radial feeder: the grid at its left end, the homes, then the EV lot. Each
     * stretch carries what the grid supplies plus all that is fed in to its left; positive flows
     * go right. From the last house on, it carries only the EVs' power, gold, and each EV takes
     * the share of its band. Stretches with almost no power are left out, but the EVs' power
     * reaches every EV or none, so that no EV seems left out.
     */
    function stretches(h) {
        const inject = homes.map(home => at(home.solar, h) - at(home.load, h)), charging = at(plan.c, h) - at(plan.d, h);
        const list = [];
        let flow = charging - sum(inject), from = 21, left = band; // the grid supplies what the rest lacks
        xs.forEach((x, i) => {
            if (Math.abs(flow) >= FAINT) list.push([from, x, flow, WHITE]);
            flow += inject[i];
            from = x;
        });
        if (Math.abs(charging) < FAINT) return list;
        carX.forEach((x, k) => {
            list.push([from, x, charging * left / band, GOLD]);
            left -= cars[k].band;
            from = x;
        });
        return list;
    }

    /** Gold lines, every 3 units, between the two curves up to clock hour `last`: the energy that moved. */
    function hatch(last) {
        const lines = [];
        for (let x = X(0.5) + 1.5; x <= X(Math.min(last, 23.5)); x += 3) {
            const h = (x - 52) / 404 * HOURS, y0 = Y(at(net, h)), y1 = Y(at(after, h));
            if (Math.abs(y0 - y1) > 1.2) lines.push(`M${short(x)} ${short(y0)}V${short(y1)}`);
        }
        return lines.length ? stroke(lines.join(''), GOLD, 1.1, { 'stroke-linecap': 'butt', opacity: 0.8 }) : '';
    }

    const kw = v => v.toFixed(1);
    const [before, afterPeak] = [day.peakBefore, day.peakAfter].map(kw);
    const fall = Math.round(100 * (1 - Number(afterPeak) / Number(before))); // from the numbers the alt text shows
    // The joint gain shown is twice the rounded half: it can differ from round(gain) by ₩1, but the tags add up to it.
    const half = Math.round(gain / 2), share = won(half), joint = won(2 * half);
    const sunPath = Array.from({ length: 41 }, (_, k) => SUNRISE + (SUNSET - SUNRISE) * k / 40).map(h => [X(h), sunY(h)]);

    return {
        seconds: SECONDS,
        alt: `A simulated day in ${homes.length} homes, ${panels} with rooftop solar, and ${cars.length} electric vehicles that stay parked nearby all day. `
            + 'The homes pool their power. The chart shows what the neighborhood buys from the grid (above the line) and sells to it (below): mist without the EVs, gold with them. '
            + `The EV owners buy ${kw(stored)} kWh of the midday surplus at the feed-in price of ${won(feedIn)} per kWh and sell ${kw(delivered)} kWh back to the homes later in the day at ${won(Math.round(offer))}, a price set by Nash bargaining. `
            + `The grid charges ${won(evening)} in the evening. The evening peak falls from ${before} to ${afterPeak} kW, `
            + `and the two sides split the joint gain of ${joint} that day equally: ${share} for all the homes together and ${share} for the EV owners.`,
        backdrop: stroke(through(sunPath), MIST, 1.2, { 'stroke-dasharray': '1 5', opacity: 0.7 })
            + pylon
            + xs.map(x => house(x, w)).join('')
            + carX.map(x => car(x, Math.min(32, spacing - 6))).join('')
            + stroke(`M21 ${LINE}H${short(carX.at(-1))}` + xs.map(x => `M${short(x)} ${STREET}V${LINE}`).join('')
                + carX.map(x => `M${short(x)} ${STREET - 2}V${LINE}`).join(''), MIST, 1, { opacity: 0.6 })
            + stroke(`M52 ${short(zero)}H456`, MIST, 1, { opacity: 0.7 })
            + label([8, zero - 5], 'buy', { 'text-anchor': 'start' }) + label([8, zero + 16], 'sell', { 'text-anchor': 'start' })
            + stroke(through(mistLine), MIST, 1.6),
        draw(time) {
            // From END on, the picture is the end of the day; only the tags still fade in.
            const final = time >= END, h = final ? HOURS : clockAt(time), out = [];
            if (!final && h > SUNRISE && h < SUNSET) {
                const shown = Math.min(steady(h, SUNRISE, 0.6), 1 - steady(h, SUNSET - 0.6, 0.6)), sun = [X(h), sunY(h)];
                out.push(element('g', { opacity: shown }, dot(sun, 13, WHITE, { opacity: 0.22 }) + dot(sun, 8.5, WHITE)));
            }
            // Each cloud sits on the sun's path at the hour it dims the panels.
            for (const { at: hour, width, depth } of clouds) out.push(cloud([X(hour), sunY(hour) + 2], 0.6 + 0.45 * width, 0.55 + 0.45 * depth));
            homes.forEach((home, i) => {
                out.push(windowOf(xs[i], w, clamp(at(home.load, h) / 2.2)));
                if (home.panel) out.push(panel(xs[i], w, clamp(at(home.solar, h) / (0.72 * home.panel))));
            });
            if (!final) {
                stretches(h).forEach(([x0, x1, flow, color]) => {
                    // Dots line up across stretches: their phase depends on x, not on the stretch.
                    const r = clamp(0.8 + 0.35 * Math.sqrt(Math.abs(flow)), 0.8, 2.6), phase = ((x0 - Math.sign(flow) * DOT_SPEED * time) % DOT_GAP + DOT_GAP) % DOT_GAP;
                    out.push(stroke(`M${short(x0)} ${LINE}H${short(x1)}`, color, 2 * r, { 'stroke-dasharray': `0 ${DOT_GAP}`, 'stroke-dashoffset': short(phase) }));
                });
            }
            const part = clamp(levelAt(plan.soc, h) / band);
            carX.forEach(x => out.push(battery(x, part)));
            if (h > 0.5) {
                const shown = goldLine.filter(([x]) => x <= X(h));
                if (h < 23.5) shown.push([X(h), Y(at(after, h))]);
                out.push(hatch(h), stroke(through(shown), GOLD, 2.6));
            }
            if (!final && h > 0.5 && h < 23.5) out.push(stroke(`M${short(X(h))} ${CHART.top - 2}V${CHART.bottom}`, WHITE, 1.2, { opacity: 0.8 }));
            if (!final) out.push(label([20, 24], clockLabel(h), { 'text-anchor': 'start' }));
            if (final) {
                out.push(element('g', { opacity: smooth(time, END, 0.5) },
                    tag([(xs[0] + xs.at(-1)) / 2, 72], `+${share}`) + tag([(LOT.left + LOT.right) / 2, 72], `+${share}`)));
            }
            return out.join('');
        },
        caption(time) {
            if (time >= END) return `The evening peak falls ${fall}%. Homes and EV owners split ${joint} equally.`;
            const h = clockAt(time);
            if (h < 8.5) return `Mist: what ${homes.length} homes, ${panels} with solar panels, buy and sell without EVs.`;
            if (h < 16.5) return `Gold: ${cars.length} parked EVs store surplus solar the grid would buy at ${won(feedIn)}/kWh.`;
            return `Nash bargaining prices EV power at ${won(Math.round(offer))}/kWh, vs. ${won(evening)} from the grid.`;
        }
    };
}

/** The figure of the Energy Systems and Electricity Markets card, and the seed of its still. */
export const figure = { scenes: [shareSolar], seed: 26 };
