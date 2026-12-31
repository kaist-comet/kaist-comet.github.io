# comet.kaist.ac.kr

To install:
https://jekyllrb.com/docs/installation/macos/

To run the web server on your local machine:
```
bundle exec jekyll serve
```


# How to Update

* `_data/members.yml` - COMET member profiles. An undergraduate researcher who is also listed under `current` or `alumni: kaist` gets a badge on the People page automatically ("Now Ph.D. student at COMET", or "COMET M.S. 2027" after graduation). The two entries must have the same `name` and `name_ko`.
* `_data/research_sectors.yml` - Research sectors: the cards on the home page (title, a summary of two or three sentences, figure) and the sections of the Research page `/research/` (`research/research.html`): `id` (the anchor each home card links to), a one-line `brief` for the summary list at the top of the Research page, a longer `description`, publication `tags`, and `code`. Each tag becomes a "Papers" link to `/publications/?tag=<id>`, which opens the publication list with that tag selected, so the papers stay current with the CV update. The figures play in an endless loop, with a new random problem in every round: `lib/sector-solvers.js` solves the problems, `lib/sector-drawings.js` draws them as scenes, and `lib/sector-figures.js` plays the scenes on the page. To add a scene, write a function in `lib/sector-drawings.js` and list it under `figures` at the end of that file. After changing a solver or a scene, run `node _tools/build-sector-figures.mjs` (Node 22.7 or later) to test it and to update the still versions in `_includes/sectors/`. The small neural networks in some scenes are real: `lib/sector-networks.js` runs them, and `python3 _tools/train-sector-networks.py WORK_FOLDER` (PyTorch, about 10 minutes) trains them and writes `lib/sector-weights.js`. The maps in `lib/sector-maps.js` come from public data; `python3 _tools/build-sector-maps.py CACHE_FOLDER` downloads the data and rebuilds them.
* `_data/research_other_areas.yml` - Other research areas, from earlier work: the cards under "Other Research Areas" on the Research page, after the four current sectors. Each area has the same fields as a sector (`id`, `figure`, `title`, `brief`, `description`, `tags`, `code`), and it does not appear on the home page. The summary list at the top of the Research page lists both files. The `figure` of an area plays like the sector figures: `lib/areas/<key>.js` draws it, and `lib/area-drawings.js` registers it under the key. Only the Research page loads these files, never the home page. Each figure's checks are in `_tools/area-checks/<key>.mjs`; `node _tools/build-sector-figures.mjs` runs them with the others and writes the still versions in `_includes/sectors/`, and `node _tools/check-area-figure.mjs <key> [--frames DIR]` checks one figure and writes preview frames to look at. Two figures draw the lab's own data: `python3 -I _tools/build-hazmat-map.py CACHE_FOLDER` (needs Poppler) rebuilds the Albany hazmat network in `lib/areas/hazmat-map.js`, and `python3 -I _tools/build-korea-map.py CACHE_FOLDER` rebuilds the Korean expressway map in `lib/areas/shared-ev-map.js`. Give both builders a `CACHE_FOLDER` outside the repository, a temporary folder for example: inside it, Jekyll would publish the downloads, and they could be committed by mistake. The credits for the data of these figures are in `research/research.html`, under the cards.
* `_data/research_methods.yml` - Methodologies: the method summaries under "Methodologies" on the Research page, after the research areas. The summary list at the top of the page lists them by title. Each method has an `id` (its anchor, kept apart from the ids of the research areas), a `title`, a one-line `summary`, and `tags` from the Methods group of `_data/publication_tags.json`. Each tag becomes a "Papers" link, as for the research areas.
* `_data/sponsors.yml` - Sponsor logos in the Projects section of the Research page (`/research/#projects`, where `/projects/` redirects), above the grant list from the CV. Logos come in a Korea group and a United States group. Put logo files in `images/sponsors/` (SVG where possible); a sponsor without a `logo` is shown by name.
* `_data/pub_non_comet.yml` - If any COMET member has publications before joining COMET, they will not appear in the publications page. But those publications can appear in the member profiles. This yml file is for such cases.

* Publication entries and `_data/publication_tags.json` are updated by Dr. Kwon's
  CV update automatically. Edit paper assignments and the authoritative
  `publication_tags.json` in the CV repository, not these synchronized copies.
  `publications/publications.html` renders the topic buttons from the registry;
  `lib/publication-filter.js` matches each button's identifier to publication
  class tokens. New topics and label changes require no template or JavaScript
  edits. The CV update validates tags before publishing and copies the registry
  together with the publication HTML and CSS.


# Deployment

* (2025-12-19) 현재 실제 웹사이트 https://comet.kaist.ac.kr 은 https://www.netlify.com 을 통해 deploy 되고 있음.
