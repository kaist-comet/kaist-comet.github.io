#!/usr/bin/env node
// Checks one figure of the Other Research Areas cards on its own, and writes frames to look at.
//
//     node _tools/check-area-figure.mjs <key> [--seed N] [--step S] [--frames DIR]
//
// It runs the source check on lib/areas/<key>.js, every check in _tools/area-checks/<key>.mjs,
// the scene rules of scene-checks.mjs on each scene, and times the posing of the still.
// It does not need the figure to be listed in lib/area-drawings.js. Marks show a try or an
// opening above AREA.developmentTry ms. With --frames, it writes standalone SVGs of the scene
// pose(scenes[0], randomizer(N)), N from --seed or the seed of the figure, every S seconds
// (default 1) from 0 to the end and then the finished picture, in two sizes each:
//     <key>-<time>.svg          labels at 15 units, 960 wide
//     <key>-<time>-phone.svg    labels at 19 units, 700 wide
// and captions.txt with the caption of every frame (time, tab, caption) and the alt text last.
// Exit code 1, with the message of the failed rule, if anything fails.

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BLUE, HEIGHT, opening, pose, WIDTH } from '../lib/sector-drawings.js';
import { randomizer } from '../lib/sector-solvers.js';
import { AREA, checkAreaSource, checkScene } from './scene-checks.mjs';

const args = process.argv.slice(2), key = args[0];
const option = name => { const i = args.indexOf(`--${name}`); return i < 0 ? undefined : args[i + 1]; };
if (!key || key.startsWith('--')) {
    console.error('usage: node _tools/check-area-figure.mjs <key> [--seed N] [--step S] [--frames DIR]');
    process.exit(1);
}

const mark = ms => (ms > AREA.developmentTry ? `  <-- over ${AREA.developmentTry} ms` : '');
const failures = [];
const attempt = (step, action) => {
    try { return action(); } catch (error) { failures.push(`${step}: ${error.message}`); console.log(`FAILED ${step}: ${error.message}`); }
};

/** One standalone SVG: the blue background, the backdrop and the drawing at `time`. */
function frame(scene, time, { width, label, gate }) {
    const style = `.sector-label{font:700 ${label}px Lato,Helvetica,sans-serif}.sector-gate{font:700 ${gate}px Lato,Helvetica,sans-serif}`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" width="${width}" height="${width * HEIGHT / WIDTH}">`
        + `<style>${style}</style><rect width="${WIDTH}" height="${HEIGHT}" fill="${BLUE}"/>${scene.backdrop}${scene.draw(time)}</svg>\n`;
}

let figure;
try { ({ figure } = await import(`../lib/areas/${key}.js`)); } catch (error) { failures.push(`load: ${error.message}`); console.log(`FAILED load: ${error.message}`); }

if (figure) {
    attempt('source', () => {
        checkAreaSource(readFileSync(new URL(`../lib/areas/${key}.js`, import.meta.url), 'utf8'));
        console.log(`passed ${key}: source`);
    });
    // The opening is timed cold, before the checks and rounds run the lazy one-time work.
    let cold;
    attempt('opening', () => {
        const begin = performance.now();
        opening(figure);
        cold = performance.now() - begin;
    });
    const { checks = [] } = await import(`./area-checks/${key}.mjs`).catch(error => { failures.push(`checks: ${error.message}`); console.log(`FAILED checks: ${error.message}`); return {}; });
    for (const check of checks) attempt(check.name, () => { check(); console.log(`passed ${key}: ${check.name}`); });
    for (const make of figure.scenes) {
        attempt(make.name, () => {
            const report = checkScene(make, randomizer(1), { area: true });
            console.log(`  ${key}, ${make.name}: median pose ${report.medianPose.toFixed(1)} ms, slowest try ${report.slowestTry.toFixed(1)} ms${mark(report.slowestTry)}, `
                + `draw ${report.drawMean.toFixed(3)} ms, largest frame ${report.largestFrame}, backdrop ${report.largestBackdrop}, ${report.distinct} distinct`);
        });
    }
    if (cold !== undefined) console.log(`  ${key}, opening: ${cold.toFixed(1)} ms${mark(cold)}`);

    const folder = option('frames');
    if (folder) {
        attempt('frames', () => {
            const seed = Number(option('seed') ?? figure.seed);
            assert.ok(Number.isInteger(seed) && seed >= 0, `--seed must be a non-negative integer, not ${option('seed')}`);
            const step = Number(option('step') ?? 1);
            assert.ok(step > 0, '--step must be positive');
            const scene = pose(figure.scenes[0], randomizer(seed));
            const times = [];
            for (let i = 0; i * step <= scene.seconds; i++) times.push(+(i * step).toFixed(6));
            times.push(Infinity);
            mkdirSync(folder, { recursive: true });
            const captions = [];
            for (const time of times) {
                const name = time === Infinity ? 'end' : String(time);
                writeFileSync(resolve(folder, `${key}-${name}.svg`), frame(scene, time, { width: 960, label: 15, gate: 13 }));
                writeFileSync(resolve(folder, `${key}-${name}-phone.svg`), frame(scene, time, { width: 700, label: 19, gate: 15 }));
                captions.push(`${name}\t${scene.caption(time)}`);
            }
            writeFileSync(resolve(folder, 'captions.txt'), captions.join('\n') + `\nalt\t${scene.alt}\n`);
            console.log(`wrote ${2 * times.length} frames of seed ${seed} (${scene.seconds} s) and captions.txt to ${folder}`);
        });
    }
}

if (failures.length) process.exit(1);
