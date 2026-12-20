// Checks of the Markets, Pricing, and Advertising figure (lib/areas/markets.js). The Kalman filter
// is held against batch Bayesian least squares, ordinary least squares and the most likely path of
// states with drift; Thompson draws against their belief; the prices against a search of the price
// grid, over many markets; and the words of the figure against its drawing.
// The checks restate the scene's scales and timeline (see priceAt and start), so a retime must update both.
// Run by build-sector-figures.mjs and check-area-figure.mjs.

import assert from 'node:assert/strict';
import { opening, pose } from '../../lib/sector-drawings.js';
import { randomizer } from '../../lib/sector-solvers.js';
import { figure, findBestPrice, gaussian, kalmanStep, poseMarket, sampleBelief, settings } from '../../lib/areas/markets.js';

const many = (count, make) => Array.from({ length: count }, (_, i) => make(i));
const sum = list => list.reduce((a, b) => a + b, 0);
/** a equals b within the share `gap` of `size`, which is |b| unless given, so that the tolerance is relative. */
const near = (a, b, gap, what, size = Math.abs(b)) => assert.ok(Math.abs(a - b) <= gap * size, `${what}: ${a} should equal ${b}`);
/** The sizes of the entries of a covariance [p11, p12, p22]: p12 is measured against sqrt(p11 * p22), which bounds it. */
const sizes = ([p11, , p22]) => [p11, Math.sqrt(p11 * p22), p22];

/** A random problem for the filter: a correlated prior, prices in [2, 5] (thousand won), sales from a line. */
function filterProblem(random, weeks, drift) {
    const center = 3.5, noise = 5 + 30 * random();
    const cov = [400 + 4000 * random(), 0, 50 + 600 * random()];
    cov[1] = (random() - 0.5) * Math.sqrt(cov[0] * cov[2]);
    const prior = { mean: [100 + 200 * random(), 20 + 60 * random()], cov };
    const prices = many(weeks, () => 2 + 3 * random());
    const sales = prices.map(p => 400 - 60 * p + noise * gaussian(random));
    return { center, noise, drift, prior, prices, sales };
}
const filtered = ({ center, noise, drift, prior, prices, sales }) =>
    prices.reduce((belief, p, t) => kalmanStep(belief, p, sales[t], { center, noise, drift }), prior);
const inverse2 = ([a, b, d]) => { const det = a * d - b * b; return [d / det, -b / det, a / det]; };

/** Solves A x = b by Gaussian elimination with partial pivoting. */
function solve(A, b) {
    const n = b.length, M = A.map((row, i) => [...row, b[i]]);
    for (let c = 0; c < n; c++) {
        let r = c;
        for (let i = c + 1; i < n; i++) if (Math.abs(M[i][c]) > Math.abs(M[r][c])) r = i;
        [M[c], M[r]] = [M[r], M[c]];
        for (let i = c + 1; i < n; i++) {
            const f = M[i][c] / M[c][c];
            for (let j = c; j <= n; j++) M[i][j] -= f * M[c][j];
        }
    }
    const x = Array(n).fill(0);
    for (let i = n - 1; i >= 0; i--) x[i] = (M[i][n] - sum(M[i].slice(i + 1, n).map((v, k) => v * x[i + 1 + k]))) / M[i][i];
    return x;
}

/** Without drift, the filter equals Bayesian least squares in one batch: (P0^-1 + H'H/s^2)^-1 (P0^-1 m0 + H'y/s^2). */
function checkBatchFilter() {
    const random = randomizer(61);
    many(300, () => {
        const problem = filterProblem(random, 1 + Math.floor(30 * random()), [0, 0]), { center, noise, prior, prices, sales } = problem;
        const P = inverse2(prior.cov), w = 1 / noise ** 2;
        let A = P, b = [P[0] * prior.mean[0] + P[1] * prior.mean[1], P[1] * prior.mean[0] + P[2] * prior.mean[1]];
        prices.forEach((p, t) => {
            const h = [1, center - p];
            A = [A[0] + w * h[0] * h[0], A[1] + w * h[0] * h[1], A[2] + w * h[1] * h[1]];
            b = [b[0] + w * h[0] * sales[t], b[1] + w * h[1] * sales[t]];
        });
        const cov = inverse2(A), mean = [cov[0] * b[0] + cov[1] * b[1], cov[1] * b[0] + cov[2] * b[1]], found = filtered(problem);
        mean.forEach((v, i) => near(found.mean[i], v, 1e-9, 'batch mean'));
        cov.forEach((v, i) => near(found.cov[i], v, 1e-9, 'batch covariance', sizes(cov)[i]));
    });
}

/**
 * With a flat prior and no drift, the filter gives the textbook least-squares line. The prior pulls the
 * slope by about noise^2 / (variance * sum of (x - mean x)^2): 3e-3 at a variance of 1e8 when a few
 * prices lie close together, 1e-6 at 1e12. Beyond 1e12, rounding errors grow instead.
 */
function checkLeastSquares() {
    const random = randomizer(62);
    many(300, () => {
        const problem = { ...filterProblem(random, 3 + Math.floor(30 * random()), [0, 0]), prior: { mean: [0, 0], cov: [1e12, 0, 1e12] } };
        const xs = problem.prices.map(p => problem.center - p), ys = problem.sales, n = xs.length;
        const mx = sum(xs) / n, my = sum(ys) / n;
        const slope = sum(xs.map((x, i) => (x - mx) * (ys[i] - my))) / sum(xs.map(x => (x - mx) ** 2));
        const found = filtered(problem);
        near(found.mean[1], slope, 1e-4, 'least-squares slope');
        near(found.mean[0], my - slope * mx, 1e-4, 'least-squares level');
    });
}

/** With drift, the filter's last state is that of the most likely path of all states, from one linear system. */
function checkMostLikelyPath() {
    const random = randomizer(63);
    many(100, () => {
        const weeks = 2 + Math.floor(25 * random()), drift = [1 + 30 * random(), 0.05 + 2 * random()];
        const problem = filterProblem(random, weeks, drift), { center, noise, prior, prices, sales } = problem, n = 2 * (weeks + 1);
        const A = many(n, () => Array(n).fill(0)), b = Array(n).fill(0);
        const add = (i, j, M) => { A[i][i] += M[0]; A[i][j] += M[1]; A[j][i] += M[1]; A[j][j] += M[2]; };
        const P = inverse2(prior.cov), Q = [1 / drift[0], 0, 1 / drift[1]], w = 1 / noise ** 2;
        add(0, 1, P);
        b[0] += P[0] * prior.mean[0] + P[1] * prior.mean[1];
        b[1] += P[1] * prior.mean[0] + P[2] * prior.mean[1];
        for (let t = 1; t <= weeks; t++) {
            const [u, v, pu, pv] = [2 * t, 2 * t + 1, 2 * t - 2, 2 * t - 1];
            add(u, v, Q); // (x_t - x_t-1)' Q^-1 (x_t - x_t-1)
            add(pu, pv, Q);
            A[u][pu] -= Q[0]; A[pu][u] -= Q[0]; A[v][pv] -= Q[2]; A[pv][v] -= Q[2];
            const h = [1, center - prices[t - 1]];
            add(u, v, [w * h[0] * h[0], w * h[0] * h[1], w * h[1] * h[1]]);
            b[u] += w * h[0] * sales[t - 1];
            b[v] += w * h[1] * sales[t - 1];
        }
        const path = solve(A, b), found = filtered(problem);
        near(found.mean[0], path[n - 2], 1e-8, 'most likely level');
        near(found.mean[1], path[n - 1], 1e-8, 'most likely slope');
        // The covariance of the last state is the last block of the inverse of A.
        const [e1, e2] = [n - 2, n - 1].map(k => solve(A, many(n, i => +(i === k)))), last = [e1[n - 2], e1[n - 1], e2[n - 1]];
        last.forEach((v, i) => near(found.cov[i], v, 1e-7, 'last covariance', sizes(last)[i]));
    });
}

/** Normal numbers have mean 0 and variance 1, and Thompson draws the mean and covariance of their belief. */
function checkThompsonDraws() {
    const random = randomizer(64), count = 200000;
    const normals = many(count, () => gaussian(random)), mean = sum(normals) / count;
    assert.ok(normals.every(Number.isFinite), 'normal numbers are finite');
    assert.ok(Math.abs(mean) < 0.01 && Math.abs(sum(normals.map(v => (v - mean) ** 2)) / count - 1) < 0.01, 'normal moments');

    const belief = { mean: [180, 55], cov: [900, -120, 64] }, draws = many(count, () => sampleBelief(belief, random));
    const average = [0, 1].map(i => sum(draws.map(d => d[i])) / count);
    const cov = [[0, 0], [0, 1], [1, 1]].map(([i, j]) => sum(draws.map(d => (d[i] - average[i]) * (d[j] - average[j]))) / count);
    average.forEach((v, i) => assert.ok(Math.abs(v - belief.mean[i]) < 4 * Math.sqrt(belief.cov[2 * i] / count), `draw mean ${v}`));
    cov.forEach((v, i) => assert.ok(Math.abs(v - belief.cov[i]) < 0.02 * (Math.sqrt(belief.cov[0] * belief.cov[2]) + Math.abs(belief.cov[i])),
        `draw covariance ${v} should be ${belief.cov[i]}`));
}

/**
 * Over 2,000 markets without the rules for a clear picture: each curve is drawn from that week's belief
 * widened by the drift, each price is the best on the 100-won grid for that curve, each belief is the
 * filter's, each estimate is the turning point of the revenue of the belief's mean line, and errors and
 * lost revenue shrink.
 */
function checkPricing() {
    const random = randomizer(65), runs = 2000, { weeks, center, bounds: [low, high] } = settings;
    const grid = many(Math.round(10 * (high - low)) + 1, i => Math.round(10 * low + i) / 10);
    const error = Array(weeks).fill(0), lost = Array(weeks).fill(0), estimateError = Array(weeks + 1).fill(0);
    const draws = { count: 0, distance: 0, level: 0, slope: 0, product: 0 };
    for (let done = 0; done < runs;) {
        const market = poseMarket(random);
        if (!market) continue;
        done++;
        const { truth: { a, b, best }, prior, model, list, estimates } = market;
        near(best, a / (2 * b), 1e-12, 'the best price of the true line');
        const revenue = p => p * (a - b * p);
        assert.equal(list.length, weeks);
        list.forEach(({ week, price, sales, guess, before, after }, t) => {
            assert.equal(week, t + 1);
            assert.equal(price, Math.round(10 * price) / 10, 'a multiple of 100 won, exactly');
            assert.ok(price >= low && price <= high, `price ${price} within bounds`);
            const sampled = p => p * (guess[0] + guess[1] * (center - p));
            const top = grid.reduce((x, y) => (sampled(y) > sampled(x) ? y : x));
            assert.equal(price, guess[1] > 0 ? top : high, 'the best grid price for the curve drawn');
            assert.deepEqual(before, t ? list[t - 1].after : prior, 'beliefs follow each other');
            assert.deepEqual(after, kalmanStep(before, price, sales, model), 'the belief after the sales');
            // The curve drawn, measured against the belief widened by a week of drift (Mahalanobis distance).
            const cov = [before.cov[0] + model.drift[0], before.cov[1], before.cov[2] + model.drift[1]], [i11, i12, i22] = inverse2(cov);
            const [e1, e2] = [guess[0] - before.mean[0], guess[1] - before.mean[1]];
            draws.count++;
            draws.distance += i11 * e1 * e1 + 2 * i12 * e1 * e2 + i22 * e2 * e2;
            draws.level += e1 / Math.sqrt(cov[0]);
            draws.slope += e2 / Math.sqrt(cov[2]);
            draws.product += (e1 * e2 - cov[1]) / Math.sqrt(cov[0] * cov[2]);
            const gap = (price - best) / best;
            // Shares of the best revenue, so the tolerance of 1e-9 is absolute.
            near(1 - revenue(price) / revenue(best), gap * gap, 1e-9, 'lost revenue for linear demand', 1);
            error[t] += Math.abs(gap) / runs;
            lost[t] += gap * gap / runs;
        });
        assert.equal(estimates.length, weeks + 1);
        estimates.forEach((p, t) => {
            // The revenue q * (level + slope * (center - q)) of the mean line turns at the estimate: its derivative,
            // level + slope * (center - 2q), is zero there. A peak would also need a positive slope, which comes
            // from the ranges of the problem rather than from the code, so it is not asserted.
            const [level, slope] = (t ? list[t - 1].after : prior).mean;
            near(2 * slope * p, level + slope * center, 1e-12, `the estimate ${p} after week ${t} as the turning point`);
            estimateError[t] += Math.abs(p - best) / best / runs;
        });
    }
    // Over 40,000 draws, a squared distance of 2 on average (chi-square, 2 degrees of freedom), no bias, the belief's correlation.
    const { count, distance, level, slope, product } = draws;
    assert.ok(Math.abs(distance / count - 2) < 0.05, `mean squared distance of the curves drawn ${distance / count}`);
    for (const [v, what] of [[level, 'level'], [slope, 'slope'], [product, 'correlation']]) assert.ok(Math.abs(v / count) < 0.02, `${what} of the curves drawn: ${v / count}`);
    const span = (list, from, to) => sum(list.slice(from, to)) / (to - from);
    assert.ok(span(error, 15, 20) < 0.6 * span(error, 0, 5), 'prices close in');
    assert.ok(span(lost, 15, 20) < 0.4 * span(lost, 0, 5), 'lost revenue shrinks');
    assert.ok(estimateError[20] < 0.5 * estimateError[0], 'the estimated best price closes in');
}

// These restate the scales and the timeline of findBestPrice in lib/areas/markets.js: a change to either there
// must be made here too. Price runs upward in thousand won and weekly sales to the right. The prior shows for
// 1 s, weeks 1 to 3 take 0.85 s each and the others 0.27 s, the reveal comes 0.1 s after week 20 ends, and the
// round lasts 10.54 s.
const priceAt = y => 1000 * (1.8 + 3.4 * (210 - y) / 178); // won
const salesAt = x => (x - 38) * 400 / 184;
const start = w => 1 + (w <= 3 ? 0.85 * (w - 1) : 2.55 + 0.27 * (w - 4)), pace = w => (w <= 3 ? 0.85 : 0.27);
const reveal = start(21) + 0.1;
const amounts = text => [...text.matchAll(/₩([\d,]+)/g)].map(m => Number(m[1].replaceAll(',', '')));
/** The centers of the circles of radius r, written as in the markup ('3.2'); its dot is matched literally. */
const circles = (markup, r) => [...markup.matchAll(new RegExp(`<circle cx="([\\d.]+)" cy="([\\d.]+)" r="${r.replaceAll('.', '\\.')}"`, 'g'))]
    .map(m => [+m[1], +m[2]]);
const salesDots = markup => circles(markup, '3.2'), priceDots = markup => circles(markup, '2.6');

/** The numbers in the captions, the labels and the alt text agree with each other and with the drawing. */
function checkMarketsFigure() {
    for (let seed = 1; seed <= 200; seed++) {
        const scene = pose(findBestPrice, randomizer(seed)), final = scene.draw(Infinity), words = scene.caption(Infinity);
        near(scene.seconds, 10.54, 1e-9, 'seconds');

        // The caption names the gold estimate first and the white best price last, as the labels show them.
        const labels = [...final.matchAll(/<text [^>]*fill="([^"]+)"[^>]*>₩([\d,]+)<\/text>/g)];
        assert.deepEqual(labels.map(([, fill]) => fill).sort(), ['#f4ae33', '#fff'], 'one gold and one white price label');
        const [gold, white] = ['#f4ae33', '#fff'].map(fill => amounts(labels.find(m => m[1] === fill)[0])[0]);
        const said = amounts(words), percent = Math.round(100 * Math.abs(gold - white) / white);
        assert.deepEqual([said[0], said.at(-1)], [gold, white], words);
        assert.ok(percent < 1 ? /within 1% of/.test(words) : words.includes(` ${percent}% from `), `${percent}%: ${words}`);
        assert.deepEqual(amounts(scene.alt), [gold, white], 'the alt text names the same prices');

        // The white label is the dashed best-price line, and that line is the best price of the dashed true curve.
        const best = Number(final.match(/<path d="M38 ([\d.]+)H402"[^>]*stroke-dasharray="2 4"/)[1]);
        assert.ok(Math.abs(priceAt(best) - white) <= 5.5, `white label ${white} at the best-price line ${priceAt(best)}`);
        const [x1, y1, x2, y2] = final.match(/<path d="M([\d.]+) ([\d.]+)L([\d.]+) ([\d.]+)"[^>]*stroke-dasharray="5 4"/).slice(1).map(Number);
        const slope = (salesAt(x2) - salesAt(x1)) / (priceAt(y1) - priceAt(y2)), level = salesAt(x1) + slope * priceAt(y1);
        assert.ok(Math.abs(level / (2 * slope) - white) <= 6, `the true curve earns most at ${level / (2 * slope)}, not ${white}`);

        // The gold label ends the gold line of estimated best prices: the guess and one point a week.
        const estimates = final.match(/<path d="(M[^"]+)" fill="none" stroke="#f4ae33" stroke-width="2\.2"/)[1].slice(1).split('L').map(p => p.split(' ').map(Number));
        assert.equal(estimates.length, 21, 'the guess and 20 weekly estimates');
        assert.ok(Math.abs(priceAt(estimates.at(-1)[1]) - gold) <= 5.5, `gold label ${gold} at the end of the estimates`);

        // 20 sales and 20 prices on the 100-won grid; every sales dot sits at the height of a price dot.
        const sold = salesDots(final), charged = priceDots(final);
        assert.equal(sold.length, 20, 'sales dots');
        assert.equal(charged.length, 20, 'price dots');
        const prices = charged.map(([, y]) => priceAt(y) / 1000);
        prices.forEach(p => assert.ok(Math.abs(10 * p - Math.round(10 * p)) < 2e-3 && p > 1.99 && p < 5.01, `price ${p}`));
        assert.deepEqual(sold.map(([, y]) => y).sort(), charged.map(([, y]) => y).sort(), 'sales dots line up with prices');

        // The share of revenue in the alt text follows from the drawn prices and the drawn best price.
        const top = priceAt(best) / 1000, share = 100 * (1 - sum(prices.map(p => ((Math.round(10 * p) / 10 - top) / top) ** 2)) / 20);
        const stated = Number(scene.alt.match(/bring ([\d.]+)% of the revenue/)[1]);
        assert.ok(Math.abs(stated - share) <= 0.06, `revenue share ${stated}% should be ${share.toFixed(3)}%`);

        // During week w, the counter reads w and w prices and sales are drawn.
        for (let w = 1; w <= 20; w++) {
            const markup = scene.draw(start(w) + 0.6 * pace(w));
            assert.match(markup, new RegExp(`>week ${w}<`));
            assert.equal(priceDots(markup).length, w, `price dots in week ${w}`);
            assert.equal(salesDots(markup).length, w, `sales dots in week ${w}`);
        }
        // In the slow weeks, the curve drawn from the band predicts sales at the week's price, on the
        // height of that week's price dot, where the actual sales dot lands.
        for (let w = 1; w <= 3; w++) {
            const markup = scene.draw(start(w) + 0.6 * pace(w));
            assert.match(markup, /stroke="#f4ae33" stroke-width="1\.3"/, `the curve drawn in week ${w}`);
            const [[, height]] = circles(markup, '3'), heightOf = ([, y]) => y;
            assert.equal(height, heightOf(priceDots(markup).at(-1)), `the drawn curve's point in week ${w}`);
            assert.ok(salesDots(markup).map(heightOf).includes(height), `the sales of week ${w}`);
        }
    }
}

/**
 * The captions tell what is drawn at that moment: in week 2, the curve drawn from the band; just before the
 * reveal, no dashed line yet; 0.6 s after it, the dashed true curve and the dashed best price.
 */
function checkCaptionsAndDrawing() {
    const week2 = start(2) + 0.5 * pace(2), before = reveal - 1e-3, after = reveal + 0.6;
    for (let seed = 1; seed <= 20; seed++) {
        const scene = pose(findBestPrice, randomizer(seed)), [sampling, waiting, revealed] = [week2, before, after].map(scene.draw);
        assert.match(scene.caption(week2), /a curve drawn from the band/, `the caption at ${week2} s`);
        assert.match(sampling, /stroke="#f4ae33" stroke-width="1\.3"/, `the curve drawn from the band at ${week2} s`);
        assert.match(sampling, /stroke="#f4ae33" stroke-width="1\.2"/, `the guide to the week at ${week2} s`);
        assert.equal(circles(sampling, '3').length, 1, `the curve's point at the price at ${week2} s`);
        assert.doesNotMatch(scene.caption(before), /[Dd]ashed/, `the caption at ${before} s`);
        assert.doesNotMatch(waiting, /stroke-dasharray/, `dashed lines at ${before} s`);
        assert.match(scene.caption(after), /^Dashed lines show the true demand curve and its best price/, `the caption at ${after} s`);
        assert.match(revealed, /stroke-dasharray="5 4"/, `the dashed true curve at ${after} s`);
        assert.match(revealed, /stroke-dasharray="2 4"/, `the dashed best price at ${after} s`);
    }
}

/**
 * Nothing blinks in the fast weeks of 0.27 s: no curve drawn from the band comes and goes, and from its
 * first appearance until the last week ends, one label always names the newest price, beside its dot.
 */
function checkSteadyWeeks() {
    for (let seed = 1; seed <= 20; seed++) {
        const scene = pose(findBestPrice, randomizer(seed));
        const namesNewestPrice = time => {
            const markup = scene.draw(time), labels = [...markup.matchAll(/<text x="([\d.]+)" y="([\d.]+)" fill="#f4ae33"[^>]*>₩[\d,]+</g)];
            assert.equal(labels.length, 1, `price labels at ${time} s`);
            const [[text, x, y]] = labels, [cx, cy] = priceDots(markup).at(-1);
            assert.equal(amounts(text)[0], Math.round(priceAt(cy) / 100) * 100, `the price named at ${time} s`);
            assert.ok(Math.abs(+x - 8 - cx) < 0.02 && Math.abs(+y - 5 - cy) < 0.02, `the price label beside the newest price dot at ${time} s`);
        };
        for (let w = 1; w <= 20; w++) {
            // Around the start of the week and the moment its price appears.
            const shown = start(w) + 0.3 * pace(w);
            (w > 1 ? [start(w) + 1e-3, shown - 1e-3, shown + 1e-3] : [shown + 1e-3]).forEach(namesNewestPrice);
            for (let k = 0; w > 3 && k < 10; k++) {
                const markup = scene.draw(start(w) + k * pace(w) / 10);
                assert.ok(!/stroke="#f4ae33" stroke-width="1\.[23]"|r="3"/.test(markup), `a curve drawn from the band in week ${w}`);
            }
        }
        namesNewestPrice(start(21) - 1e-3); // as the last week ends
    }
}

/** The still version: a guess 24% below the best price, an estimate that ends 1% from it, and early prices spread wide. */
function checkStill() {
    const still = opening(figure), final = still.draw(Infinity);
    assert.equal(still.caption(Infinity), 'After 20 weeks, the estimate ₩3,730 is 1% from the best, ₩3,760.');
    // The gold line of estimates starts at the guess, and the prices of weeks 1 to 5 spread over 2,000 won.
    assert.equal(Math.round(priceAt(Number(final.match(/<path d="M248 ([\d.]+)L/)[1])) / 10) * 10, 2860, 'the guess');
    assert.deepEqual(priceDots(final).slice(0, 5).map(([, y]) => Math.round(priceAt(y) / 100) * 100), [2400, 2600, 4400, 4200, 3700]);
}

export const checks = [checkBatchFilter, checkLeastSquares, checkMostLikelyPath, checkThompsonDraws, checkPricing, checkMarketsFigure,
    checkCaptionsAndDrawing, checkSteadyWeeks, checkStill];
