// The figures of the Other Research Areas cards on the Research page. Only those cards use this
// file; the player (sector-figures.js) imports it when a card needs it, so the home page never
// loads it. The four main cards stay in sector-drawings.js.
//
// To add a figure:
//   1. write a module lib/areas/<key>.js that exports `figure = { scenes: [scene], seed }`,
//      with the same scene contract as sector-drawings.js, and the solvers its checks use;
//   2. write _tools/area-checks/<key>.mjs, which exports `checks = [function, ...]`;
//   3. add the figure below under the key of its card;
//   4. run `node _tools/build-sector-figures.mjs`, which checks it and writes its still.
// For one figure, `node _tools/check-area-figure.mjs <key>` is faster.

/** The figure of each card, in card order: { [key]: { scenes, seed } }. */
export const figures = {};
