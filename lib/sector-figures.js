// Plays the research figures on the home page in an endless loop. Every round poses a new
// random problem, and cards with several scenes take turns between them.
//
// The page starts with finished figures from _includes/sectors/, which also serve visitors
// without JavaScript. A figure runs only while it is on the screen. One button pauses them all;
// with reduced motion they start paused.

import { figures, opening } from './sector-drawings.js';

const FADE = 0.45, HOLD = 2.8; // seconds
const FRAME = 1000 / 62; // at most 60 frames per second, also on faster screens

const section = document.querySelector('.research-sectors');
const button = section.querySelector('.sector-pause');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function whenIdle(task) {
    if (window.requestIdleCallback) return window.requestIdleCallback(task, { timeout: 250 });
    setTimeout(() => {
        const until = performance.now() + 5;
        task({ timeRemaining: () => until - performance.now() });
    }, 16);
}

/** The figure of one card. `advance` moves it along by some seconds. */
function createPlayer(card, wait) {
    const stage = card.querySelector('.sector-card__stage'), caption = card.querySelector('.sector-card__caption');
    const [backdrop, drawing] = stage.querySelectorAll('svg');
    const figure = figures[card.dataset.figure];
    // After the still version, every visit continues with a different scene of the card.
    let scene = opening(figure), turn = Math.floor(Math.random() * Math.max(1, figure.scenes.length - 1)), next = null;
    let clock = FADE + scene.seconds + HOLD - wait, finished = true; // the still version is on the page

    const upcoming = () => figure.scenes[(turn + 1) % figure.scenes.length];

    /** Look for the next problem in short tries, so that the other figures keep moving. */
    function prepare(deadline) {
        do next ??= upcoming()(Math.random); while (!next && deadline.timeRemaining() > 2);
        if (!next) whenIdle(prepare);
    }

    function draw(time) {
        drawing.innerHTML = scene.draw(time);
        const text = scene.caption(time);
        if (caption.textContent !== text) caption.textContent = text;
    }

    function change() {
        [scene, next, turn, clock, finished] = [next, null, turn + 1, 0, false];
        stage.setAttribute('aria-label', scene.alt);
        backdrop.innerHTML = scene.backdrop;
        draw(0);
    }

    whenIdle(prepare);
    return {
        stage,
        advance(seconds) {
            clock += seconds;
            // Hold the last frame until the next problem is ready. Never solve it in the render loop.
            if (!next) clock = Math.min(clock, FADE + scene.seconds + HOLD);
            const time = clock - FADE, left = scene.seconds + HOLD - time;
            if (left <= -FADE) return change();
            if (!finished && time > 0) {
                finished = time >= scene.seconds;
                draw(finished ? Infinity : time);
                if (finished) whenIdle(prepare);
            }
            stage.style.opacity = Math.min(1, clock / FADE, 1 + left / FADE);
        },
        finish() {
            if (!finished) whenIdle(prepare);
            finished = true;
            clock = Math.max(clock, FADE + scene.seconds);
            draw(Infinity);
            stage.style.opacity = 1;
        }
    };
}

const players = new Map(), visible = new Set();
let paused = reducedMotion.matches, request = 0, last = 0;

function step(now) {
    request = requestAnimationFrame(step);
    if (now - last < FRAME) return;
    const seconds = Math.min(0.1, (now - last) / 1000); // no jumps after a break
    last = now;
    visible.forEach(player => player.advance(seconds));
}

function update() {
    const run = !paused && visible.size > 0;
    if (run && !request) {
        last = performance.now();
        request = requestAnimationFrame(step);
    } else if (!run) {
        cancelAnimationFrame(request);
        request = 0;
    }
}

function setPaused(value) {
    paused = value;
    button.classList.toggle('is-paused', paused);
    button.setAttribute('aria-label', paused ? 'Play the figures' : 'Pause the figures');
    update();
}

section.querySelectorAll('.sector-card').forEach((card, i) => {
    const player = createPlayer(card, 1.4 + 1.1 * i); // one card after the other
    players.set(player.stage, player);
});

const watcher = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) visible[isIntersecting ? 'add' : 'delete'](players.get(target));
    update();
}, { threshold: 0.3 });
players.forEach((player, stage) => watcher.observe(stage));

button.addEventListener('click', () => setPaused(!paused));
reducedMotion.addEventListener('change', () => setPaused(reducedMotion.matches));
addEventListener('beforeprint', () => players.forEach(player => player.finish()));
setPaused(paused);
button.hidden = false;
