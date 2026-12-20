// Markets, Pricing, and Advertising: a seller learns an unknown demand curve week by week, and its
// price closes in on the best one.
//
// It follows Chung, Li, Yao, Kwon and Friesz (2012), "Demand Learning and Dynamic Pricing under
// Competition in a State-Space Framework", IEEE Transactions on Engineering Management 59(2): demand
// is a state-space model learned from sales, and prices are set from the current estimates.
// Simplified here: one seller without competitors, a straight demand line that stays the same, noise
// of a known size, and a two-state Kalman filter in place of the paper's Markov chain Monte Carlo.
// The prices come from Thompson sampling rather than the paper's plug-in step, because charging the
// best price of the current estimate stops learning at about 7% from the best price.
//
// Prices are in thousands of won, sales in units per week. The seller's model is
//     sales = level + slope * (center - price) + noise.
// Out of caution, the model lets its state [level, slope] drift as a small random walk, which keeps it
// a state-space model; the true line does not move. Covariances are [p11, p12, p22].

import { between, BLUE, clamp, dot, eased, element, GOLD, label, MIST, short, smooth, steady, stroke, sum, through, WHITE, won } from '../sector-drawings.js';

/* ---------------------------------------- Demand learning */

/** A standard normal number (Box-Muller). 1 - random() is in (0, 1], so the logarithm is finite. */
export function gaussian(random) {
    return Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
}

/**
 * One week of a Kalman filter for sales = level + slope * (center - price) + noise. The state
 * [level, slope] first drifts as a random walk with variances `drift`, then the week's sales update it.
 */
export function kalmanStep({ mean, cov }, price, sales, { center, noise, drift }) {
    const [p11, p12, p22] = [cov[0] + drift[0], cov[1], cov[2] + drift[1]];
    const h = [1, center - price], ph = [p11 * h[0] + p12 * h[1], p12 * h[0] + p22 * h[1]];
    const s = h[0] * ph[0] + h[1] * ph[1] + noise * noise, error = sales - (h[0] * mean[0] + h[1] * mean[1]);
    return {
        mean: [mean[0] + ph[0] * error / s, mean[1] + ph[1] * error / s],
        cov: [p11 - ph[0] * ph[0] / s, p12 - ph[0] * ph[1] / s, p22 - ph[1] * ph[1] / s]
    };
}

/** The price at which the revenue p * (level + slope * (center - p)) of the line [level, slope] peaks. */
export const bestPrice = ([level, slope], center) => (level + slope * center) / (2 * slope);

/** One draw from the normal belief N(mean, cov), through the Cholesky factor of cov. */
export function sampleBelief({ mean, cov }, random) {
    const l11 = Math.sqrt(cov[0]), l21 = cov[1] / l11, l22 = Math.sqrt(Math.max(0, cov[2] - l21 * l21));
    const z1 = gaussian(random), z2 = gaussian(random);
    return [mean[0] + l11 * z1, mean[1] + l21 * z1 + l22 * z2];
}

/**
 * Weeks of selling by Thompson sampling. Each week the price is the best one, on the 100-won grid and
 * within `bounds`, for a line drawn from the belief after a week of drift; the week's sales then update it. The
 * truth { a, b, noise } sells a - b * price + noise, in whole units. Null if sales would be negative,
 * which a straight demand line cannot explain.
 */
export function learnDemand({ truth, prior, model, bounds, weeks }, random) {
    const { center, drift } = model, list = [];
    let belief = prior;
    for (let week = 1; week <= weeks; week++) {
        const guess = sampleBelief({ mean: belief.mean, cov: [belief.cov[0] + drift[0], belief.cov[1], belief.cov[2] + drift[1]] }, random);
        // With a positive slope the revenue is concave, so its peak, rounded and then clamped, is the best grid price.
        const price = clamp(Math.round(10 * (guess[1] > 0 ? bestPrice(guess, center) : bounds[1])) / 10, ...bounds);
        const sales = Math.round(truth.a - truth.b * price + truth.noise * gaussian(random));
        if (sales < 0) return null;
        const after = kalmanStep(belief, price, sales, model);
        list.push({ week, price, sales, guess, before: belief, after });
        belief = after;
    }
    return list;
}

/** Prices in thousands of won, sales in units per week. */
export const settings = {
    weeks: 20, center: 3.5, bounds: [2, 5],
    spread: [80, 25], // standard deviations of the seller's prior on level and slope
    walk: [2, 0.3], // standard deviations of the weekly random walk of level and slope in the seller's model
    noise: [0.04, 0.07] // standard deviation of weekly sales, as a share of the sales at the best price
};

/** The line [level, slope] whose revenue peaks at the price `top`, where it sells `most`. */
const lineThrough = (top, most, center) => [most * (2 - center / top), most / top];

/**
 * A market and its weeks of selling, or null if sales would be negative. The true best price and the
 * sales there, and the seller's guess of both, come from the same ranges, independently.
 */
export function poseMarket(random) {
    const { weeks, center, bounds, spread, walk, noise: share } = settings;
    const draw = () => [2.8 + 1.6 * random(), 150 + 100 * random()];
    const [best, most] = draw(), [guessBest, guessMost] = draw();
    const truth = { a: 2 * most, b: most / best, best, noise: (share[0] + (share[1] - share[0]) * random()) * most };
    const model = { center, noise: truth.noise, drift: walk.map(v => v * v) };
    const prior = { mean: lineThrough(guessBest, guessMost, center), cov: [spread[0] ** 2, 0, spread[1] ** 2] };
    const list = learnDemand({ truth, prior, model, bounds, weeks }, random);
    if (!list) return null;
    // The estimated best price before the first week and after each week.
    const estimates = [prior, ...list.map(({ after }) => after)].map(({ mean }) => bestPrice(mean, center));
    return { truth, model, prior, list, estimates };
}

/* ---------------------------------------- The scene */

// Price runs upward in both panels, from 1.8 (thousand won) at y = 210 to 5.2 at y = 32. The left panel
// shows weekly sales from 0 to 400 to the right; the right panel shows weeks 1 to 20, and the guess at x = 248.
const LOW = 1.8, HIGH = 5.2, MOST = 400;
const y = p => 210 - 178 * (p - LOW) / (HIGH - LOW);
const x = q => 38 + 184 * q / MOST;
const weekX = w => 258 + 140 * (w - 1) / (settings.weeks - 1);

/** An opacity attribute, left out when the mark is fully shown. */
const seen = opacity => (opacity < 1 ? { opacity } : {});

/** The part of the line sales = level + slope * (center - price) inside the left panel, as one straight segment. */
function lineOf([level, slope], center) {
    let low = LOW, high = HIGH;
    const priceAt = q => center - (q - level) / slope; // where the line sells q
    if (slope > 0) [low, high] = [Math.max(low, priceAt(MOST)), Math.min(high, priceAt(0))];
    else if (slope < 0) [low, high] = [Math.max(low, priceAt(0)), Math.min(high, priceAt(MOST))];
    else if (level < 0 || level > MOST) return '';
    return low < high ? through([low, high].map(p => [x(level + slope * (center - p)), y(p)])) : '';
}

/** Mean sales at price p under a belief, and the standard deviation of that mean. */
function predict({ mean, cov }, p, center) {
    const h = center - p;
    return [mean[0] + h * mean[1], Math.sqrt(Math.max(0, cov[0] + 2 * h * cov[1] + h * h * cov[2]))];
}

/** A belief between two others. A mix of two covariances is a covariance too. */
const mix = (a, b, s) => ({ mean: a.mean.map((v, i) => v + s * (b.mean[i] - v)), cov: a.cov.map((v, i) => v + s * (b.cov[i] - v)) });

/** A seller learns its demand week by week, and its price closes in on the best one. */
export function findBestPrice(random) {
    const market = poseMarket(random);
    if (!market) return null;
    const { truth, prior, list, estimates, model: { center } } = market, weeks = list.length, final = estimates[weeks];
    const off = p => Math.abs(p - truth.best) / truth.best, onPrices = p => p >= LOW + 0.05 && p <= HIGH - 0.05;
    const onSales = q => q >= 0 && q <= MOST, onAxes = ({ price, sales, guess }) => onSales(sales) && onSales(guess[0] + guess[1] * (center - price));
    // A clear picture: the guess is visibly off, the estimate closes in, and the last prices have settled.
    if (off(estimates[0]) < 0.12 || off(final) > 0.06 || sum(list.slice(-4).map(({ price }) => off(price))) / 4 > 0.1) return null;
    // The estimates, the sales and the curves drawn stay on the axes; written so that NaN fails too.
    if (!estimates.every(onPrices) || !list.every(onAxes)) return null;

    // The first weeks run slowly, so that the steps of a week can be followed: a curve drawn from the band,
    // its best price, the sales at that price, and the update of the belief.
    const slowWeeks = 3, slow = 0.85, fast = 0.27, pace = w => (w <= slowWeeks ? slow : fast);
    const start = w => 1 + slow * Math.min(w - 1, slowWeeks) + fast * Math.max(0, w - 1 - slowWeeks);
    const end = start(weeks + 1), reveal = end + 0.1, seconds = reveal + 2.3; // a short pause before the reveal
    const weekAt = time => { let w = 0; while (w < weeks && time >= start(w + 1)) w++; return w; }; // weeks begun
    const priceShown = w => start(w) + 0.3 * pace(w); // when the price of week w appears
    const learned = (w, time) => smooth(time, start(w) + 0.5 * pace(w), 0.5 * pace(w)); // share of week w's sales taken in

    // Labels and words show prices rounded to 10 won, and the percentage follows from those.
    const tens = p => Math.round(100 * p) * 10, shownFinal = tens(final), shownBest = tens(truth.best);
    const percent = Math.round(100 * Math.abs(shownFinal - shownBest) / shownBest);
    const closing = `After ${weeks} weeks, the estimate ${won(shownFinal)} is ${percent < 1 ? 'within 1% of' : `${percent}% from`} the best, ${won(shownBest)}.`;
    // Expected revenue under the true line, so that the noise cannot lift it above the best.
    const revenue = p => p * (truth.a - truth.b * p), share = sum(list.map(({ price }) => revenue(price))) / (weeks * revenue(truth.best));

    function draw(time) {
        const w = weekAt(time), belief = w ? mix(list[w - 1].before, list[w - 1].after, learned(w, time)) : prior;
        const shown = eased(time, 0.1, 0.6), truthShown = steady(time, reveal, 0.5), bestShown = steady(time, reveal + 0.3, 0.5);
        const out = [];
        // The band of likely demand lines: mean sales within two standard deviations, at 35 prices.
        if (shown > 0) {
            const low = [], high = [];
            for (let k = 0; k <= 34; k++) {
                const p = LOW + (HIGH - LOW) * k / 34, [m, s] = predict(belief, p, center);
                low.push([x(clamp(m - 2 * s, 0, MOST)), y(p)]);
                high.push([x(clamp(m + 2 * s, 0, MOST)), y(p)]);
            }
            out.push(element('path', { d: through([...low, ...high.reverse()]) + 'Z', fill: MIST, opacity: 0.3 * shown }));
            const estimated = lineOf(belief.mean, center);
            if (estimated) out.push(stroke(estimated, GOLD, 2.6, seen(shown)));
        }
        // The true demand line above the gold one, so that it shows where they overlap, and its best price.
        if (truthShown > 0) out.push(stroke(lineOf([truth.a - truth.b * center, truth.b], center), WHITE, 1.8, { 'stroke-dasharray': '5 4', ...seen(truthShown) }));
        if (bestShown > 0) out.push(stroke(`M38 ${short(y(truth.best))}H402`, WHITE, 1.3, { 'stroke-dasharray': '2 4', ...seen(bestShown) }));
        // This week's Thompson sample: a line drawn from the band, its point at the chosen price, and a guide to
        // the week. Only in the slow weeks: in a week of 0.27 s, it would blink.
        if (w && w <= slowWeeks) {
            const { price, guess } = list[w - 1], d = pace(w), t0 = start(w);
            const opacity = steady(time, t0, 0.15 * d) * (1 - steady(time, t0 + 0.75 * d, 0.25 * d));
            if (opacity > 0) {
                const at = [x(guess[0] + guess[1] * (center - price)), y(price)], reach = smooth(time, t0 + 0.15 * d, 0.2 * d);
                out.push(element('g', seen(opacity), stroke(lineOf(guess, center), GOLD, 1.3, { opacity: 0.85 })
                    + (reach > 0 ? stroke(through([at, [at[0] + reach * (weekX(w) - at[0]), at[1]]]), GOLD, 1.2, { opacity: 0.7 }) : '')
                    + dot(at, 3, GOLD)));
            }
        }
        list.slice(0, w).forEach(({ week, price, sales }) => {
            const opacity = steady(time, start(week) + 0.4 * pace(week), 0.15 * pace(week));
            if (opacity > 0) out.push(dot([x(sales), y(price)], 3.2, WHITE, { stroke: BLUE, 'stroke-width': 1, ...seen(opacity) }));
        });
        // The estimated best price after each week, from the guess on. The newest point grows out of the one
        // before it as the belief takes in the week's sales, so that the line never jumps.
        const point = k => [k ? weekX(k) : 248, y(estimates[k])], growth = w ? learned(w, time) : 0;
        const path = [point(0), ...list.slice(0, Math.max(0, w - 1)).map(({ week }) => point(week))];
        if (growth > 0) path.push(between(point(w - 1), point(w), growth));
        if (path.length > 1) out.push(stroke(through(path), GOLD, 2.2));
        list.slice(0, w).forEach(({ week, price }) => {
            const opacity = steady(time, priceShown(week), 0.08 * pace(week));
            if (opacity > 0) out.push(dot([weekX(week), y(price)], 2.6, GOLD, seen(opacity)));
        });
        // Direct labels. The newest price stays on until the next one appears, so that it never blinks.
        const priced = w && time < priceShown(w) ? w - 1 : w; // weeks whose price is shown
        const pricing = steady(time, priceShown(1), 0.08 * pace(1)) * (1 - steady(time, end, reveal - end));
        if (priced && pricing > 0) {
            const { price } = list[priced - 1];
            out.push(label([weekX(priced) + 8, y(price) + 5], won(tens(price)), { 'text-anchor': 'start', fill: GOLD, ...seen(pricing) }));
        }
        // After the reveal, the final estimate and the best price, the higher one on top.
        if (bestShown > 0) {
            const above = final >= truth.best;
            out.push(label([408, y(final) + (above ? -5 : 17)], won(shownFinal), { 'text-anchor': 'start', fill: GOLD, ...seen(bestShown) }));
            out.push(label([408, y(truth.best) + (above ? 17 : -5)], won(shownBest), { 'text-anchor': 'start', ...seen(bestShown) }));
        }
        if (w) out.push(label([402, 231], `week ${w}`, { 'text-anchor': 'end' }));
        return out.join('');
    }

    return {
        seconds,
        backdrop: stroke('M38 24V210H222', MIST, 1.3) + stroke('M244 210H402', MIST, 1.3)
            + label([38, 18], 'price', { 'text-anchor': 'start' }) + label([222, 231], 'weekly sales', { 'text-anchor': 'end' }),
        draw,
        caption(time) {
            if (time < start(1)) return 'The gold line is a seller’s guess of how sales fall as prices rise.';
            if (time < start(slowWeeks + 1)) return 'Each week, the price is the best one for a curve drawn from the band.';
            if (time < start(12)) return 'Sales, the white dots, narrow the band of likely demand curves.';
            if (time < reveal) return 'On the right, the estimated best price settles as the band narrows.';
            if (time < reveal + 1.2) return 'Dashed lines show the true demand curve and its best price.';
            return closing;
        },
        alt: `A simulated seller, alone in its market, learns a straight-line demand curve over ${weeks} weeks. `
            + 'On the left, white dots are weekly sales at each price, and a Kalman filter turns them into the gold estimate with a band for its uncertainty. '
            + 'Each price is the best one for a curve drawn from the band (Thompson sampling). '
            + `On the right, gold dots are the prices and the gold line the estimated best price, which ends at ${won(shownFinal)}. `
            + `Dashed lines show the true curve and its best price, ${won(shownBest)}. `
            + `Over the ${weeks} weeks, the prices bring ${(100 * share).toFixed(1)}% of the revenue that the best price would bring.`
    };
}

/** The pricing figure, and the seed of the problem in its still version. */
export const figure = { scenes: [findBestPrice], seed: 10 };
