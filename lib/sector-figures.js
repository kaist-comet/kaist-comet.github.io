// Plays the research figures on the home page and the Research page in an endless loop. Every
// round poses a new random problem, and cards with several scenes take turns between them.
//
// The page starts with finished figures from _includes/sectors/, which also serve visitors
// without JavaScript. A figure runs only while it is on the screen. The pause button pauses them
// all, and so does its twin on the Research page, so both always show the same state; with
// reduced motion they start paused.
//
// The four main figures come from sector-drawings.js. The figures of the Other Research Areas
// cards live in area-drawings.js, which loads on demand: the home page never requests it.

import { figures, opening } from './sector-drawings.js';

const FADE = 0.45, HOLD = 2.8; // seconds
const FRAME = 1000 / 62; // at most 60 frames per second, also on faster screens

const buttons = document.querySelectorAll('.sector-pause');
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function whenIdle(task) {
    if (window.requestIdleCallback) return window.requestIdleCallback(task, { timeout: 250 });
    setTimeout(() => {
        const until = performance.now() + 5;
        task({ timeRemaining: () => until - performance.now() });
    }, 16);
}

/** The figure of one card. `advance` moves it along by some seconds. */
function createPlayer(card, figure, wait) {
    const stage = card.querySelector('.sector-card__stage'), caption = card.querySelector('.sector-card__caption');
    const [backdrop, drawing] = stage.querySelectorAll('svg');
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
    buttons.forEach(button => {
        button.classList.toggle('is-paused', paused);
        button.setAttribute('aria-label', paused ? 'Play the figures' : 'Pause the figures');
    });
    update();
}

// Created before any player, so that every card is watched from the start.
const watcher = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) visible[isIntersecting ? 'add' : 'delete'](players.get(target));
    update();
}, { threshold: 0.3 });

// A card whose figure fails keeps its still, and the other cards go on.
function addPlayer(card, figure, wait) {
    try {
        const player = createPlayer(card, figure, wait);
        players.set(player.stage, player);
        watcher.observe(player.stage);
    } catch (error) {
        console.error(`The figure "${card.dataset.figure}" failed to start:`, error);
    }
}

const cards = [...document.querySelectorAll('.sector-card[data-figure]')].map(card => ({
    card,
    key: card.dataset.figure,
    // One card after the other within its section
    wait: 1.4 + 1.1 * [...(card.closest('section') ?? document).querySelectorAll('.sector-card[data-figure]')].indexOf(card)
}));

cards.filter(({ key }) => figures[key]).forEach(({ card, key, wait }) => addPlayer(card, figures[key], wait));

// The other cards keep their still figures if the registry fails to load.
const others = cards.filter(({ key }) => !figures[key]);
if (others.length) {
    import('./area-drawings.js').then(({ figures: areaFigures }) => {
        const queue = others.filter(({ key }) => areaFigures[key]);
        // A key in neither registry leaves the card with its still: say so, so that a typo does not go unnoticed.
        others.filter(({ key }) => !areaFigures[key]).forEach(({ key }) => console.warn(`The figure "${key}" is in neither registry; its card keeps its still.`));
        // One player per idle callback, so that the figures already running keep moving.
        const create = () => {
            const { card, key, wait } = queue.shift();
            addPlayer(card, areaFigures[key], wait);
            if (queue.length) whenIdle(create);
        };
        if (queue.length) whenIdle(create);
    }).catch(error => console.warn('The figures of the other research areas failed to load:', error));
}

buttons.forEach(button => button.addEventListener('click', () => setPaused(!paused)));
reducedMotion.addEventListener('change', () => setPaused(reducedMotion.matches));
addEventListener('beforeprint', () => players.forEach(player => player.finish()));
setPaused(paused);
buttons.forEach(button => { button.hidden = false; });
