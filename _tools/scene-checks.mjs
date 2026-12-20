// Checks that every scene of the research figures must pass: complete drawings, short captions,
// a steady pace and, for the figures of the Other Research Areas cards, stricter rules on text,
// size, speed and repeatability. Used by build-sector-figures.mjs and check-area-figure.mjs.
// Node 22.7 or later, no packages.

import assert from 'node:assert/strict';
import { pose } from '../lib/sector-drawings.js';
import { randomizer } from '../lib/sector-solvers.js';

/** Limits for the area figures. Times are in ms, sizes in characters. */
export const AREA = { tryFactor: 1.2, developmentTry: 20, drawMean: 0.5, frame: 25000, backdrop: 80000 };

/** Advance widths of Lato Bold in thousandths of an em, measured in Chrome (canvas measureText, 700 1000px Lato); other characters count 800. */
const ADVANCES = new Map(Array.from(` !"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_\`abcdefghijklmnopqrstuvwxyz{|}~₩–—’‘“”×°⁰¹²³⁴⁵⁶⁷⁸⁹·…≈−`, (c, i) => [c, [193,361,422,580,580,803,714,238,300,300,400,580,225,359,225,387,580,580,580,580,580,580,580,580,580,580,265,265,580,580,580,421,823,710,652,671,748,573,562,723,756,314,437,698,517,930,756,800,625,800,655,537,595,728,710,1047,679,655,617,300,391,300,580,394,319,524,570,477,570,535,351,518,569,271,269,552,271,842,569,569,566,570,409,437,387,569,534,791,540,534,470,300,300,300,580,1024,569,842,225,225,391,391,580,402,278,333,333,333,278,278,278,278,278,278,280,759,549,580][i]]));
const UNKNOWN_ADVANCE = 800;

const FRAME = { left: -2, right: 482, top: -2, bottom: 242 };
const ALLOWED_PLURALS = new Set(['species', 'series']);
const BROKEN = /NaN|undefined|Infinity|null/;
const SOURCE_RULES = [
    [/Math\.random/, 'Math.random (use the random argument)'],
    [/\bDate\b/, 'Date (the clock makes figures differ between runs)'],
    [/performance\.now/, 'performance.now (the clock makes figures differ between runs)'],
    [/toLocaleString\((?!'en-US')/, "toLocaleString needs 'en-US' as its argument"]
];

/** Throws if the source of an area figure reads the clock, uses hidden randomness or a local number format. */
export function checkAreaSource(text) {
    String(text).split('\n').forEach((line, i) => {
        for (const [pattern, rule] of SOURCE_RULES) {
            const found = pattern.exec(line);
            assert.ok(!found, `line ${i + 1}: ${rule}: ${line.trim()}`);
        }
    });
}

/**
 * Estimated boxes of the text elements that are not inside a transformed element. Widths come
 * from the advances of Lato Bold; an entity counts as one unknown character.
 */
export function labelBoxes(markup, size = 19) {
    const boxes = [], open = [], tags = /<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g;
    const attribute = (attributes, name) => new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(attributes)?.[1];
    for (let tag; (tag = tags.exec(markup));) {
        const [, closing, name, attributes, selfClosing] = tag;
        if (closing) { open.pop(); continue; }
        const transformed = /(?:^|\s)transform=/.test(attributes);
        if (name === 'text' && !transformed && !open.some(Boolean)) {
            const end = markup.indexOf('</text>', tags.lastIndex);
            const text = markup.slice(tags.lastIndex, end < 0 ? undefined : end).replace(/<[^>]*>/g, '');
            const classes = attribute(attributes, 'class') ?? '';
            const fontSize = classes.includes('sector-label') ? size : classes.includes('sector-gate') ? size - 4
                : Number(attribute(attributes, 'font-size') ?? size);
            const advance = Array.from(text.replace(/&[#\w]+;/g, '\u0001'), c => ADVANCES.get(c) ?? UNKNOWN_ADVANCE).reduce((a, b) => a + b, 0);
            const width = fontSize * advance / 1000, x = Number(attribute(attributes, 'x') ?? 0), y = Number(attribute(attributes, 'y') ?? 0);
            const anchor = attribute(attributes, 'text-anchor') ?? 'start';
            const left = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
            boxes.push({ text, left, right: left + width, top: y - 0.75 * fontSize, bottom: y + 0.22 * fontSize });
        }
        if (!selfClosing) open.push(transformed);
    }
    return boxes;
}

const outside = ({ left, right, top, bottom }) => left < FRAME.left || right > FRAME.right || top < FRAME.top || bottom > FRAME.bottom;

/** Throws if text counts "1 stations" or breaks the quoting of an attribute. */
function checkText(name, text, where) {
    assert.ok(!/["<>&]/.test(text), `${name}: no quotes, <, > or & in captions and alt text (${where})`);
    for (const [, word] of text.matchAll(/(?<![\d.,₩])\b1 ([a-z]+s)\b/g)) {
        assert.ok(ALLOWED_PLURALS.has(word), `${name}: "1 ${word}" in ${where}`);
    }
}

function checkLabels(name, markup) {
    for (const box of labelBoxes(markup)) {
        assert.ok(!outside(box), `${name}: label "${box.text}" is outside the frame at 19 units`);
    }
}

/**
 * Many random rounds of one scene. `random` is used as the old build did: `pose`, then 60 draws
 * for the times, in every round, so that the rounds do not change. With `area`, the stricter rules
 * of the Other Research Areas figures apply as well.
 */
export function checkScene(make, random, { area = false } = {}) {
    const name = make.name, posed = [], seen = new Set();
    let slowestTry = 0, drawTime = 0, drawCount = 0, largestFrame = 0, largestBackdrop = 0;
    const timed = Object.defineProperty(r => {
        const begin = performance.now(), scene = make(r);
        slowestTry = Math.max(slowestTry, performance.now() - begin);
        return scene;
    }, 'name', { value: name });

    for (let round = 0; round < 120; round++) {
        const begin = performance.now(), scene = pose(timed, random);
        posed.push(performance.now() - begin);
        assert.ok(scene.seconds > 5 && scene.seconds < 13, `${name} takes ${scene.seconds} s`);
        assert.ok(!BROKEN.test(scene.backdrop + scene.alt), `${name}: backdrop or alt text is incomplete`);
        if (area) {
            checkText(name, scene.alt, 'the alt text');
            largestBackdrop = Math.max(largestBackdrop, scene.backdrop.length);
            assert.ok(scene.backdrop.length <= AREA.backdrop, `${name}: a backdrop of ${scene.backdrop.length} characters`);
            checkLabels(name, scene.backdrop);
        }
        for (const time of [0, ...Array.from({ length: 60 }, () => scene.seconds * random()), Infinity]) {
            const begin = performance.now(), markup = scene.draw(time), caption = scene.caption(time);
            drawTime += performance.now() - begin;
            drawCount++;
            assert.ok(!BROKEN.test(markup + caption), `${name} at ${time} s`);
            assert.ok(caption.length <= 72, `${name}: too long: ${caption}`);
            if (area) {
                checkText(name, caption, `the caption at ${time} s`);
                largestFrame = Math.max(largestFrame, markup.length);
                assert.ok(markup.length <= AREA.frame, `${name}: a frame of ${markup.length} characters`);
                checkLabels(name, markup);
            }
        }
        seen.add(scene.draw(Infinity));
    }
    assert.ok(seen.size > 100, `${name} must not repeat itself`);

    const drawMean = drawTime / drawCount;
    if (area) {
        assert.ok(drawMean <= AREA.drawMean, `${name}: draw and caption take ${drawMean.toFixed(2)} ms on average`);
        // After the rounds above, so that the stream of `random` is the same as without `area`.
        for (const seed of [1, 2, 3]) {
            const [a, b] = [pose(make, randomizer(seed)), pose(make, randomizer(seed))];
            const same = scene => JSON.stringify([scene.backdrop, scene.alt, scene.draw(0), scene.draw(scene.seconds / 2),
                scene.draw(Infinity), scene.caption(Infinity)]);
            assert.equal(same(a), same(b), `${name} must give the same drawing for the same seed`);
        }
    }
    posed.sort((a, b) => a - b);
    return { medianPose: posed[60], slowestPose: posed.at(-1), slowestTry, drawMean, largestFrame, largestBackdrop, distinct: seen.size };
}
