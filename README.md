# comet.kaist.ac.kr

To install:
https://jekyllrb.com/docs/installation/macos/

To run the web server on your local machine:
```
bundle exec jekyll serve
```


# How to Update

* `_data/members.yml` - COMET member profiles
* `_data/research_sectors.yml` - Research sectors: the cards on the home page (title, a summary of two or three sentences, figure) and the sections of the Research page `/research/` (`research/research.html`): `id` (the anchor each home card links to), a longer `description`, publication `tags` for "See all papers" links, selected `papers`, `grants` and `code`. Each paper's `anchor` is the id of its abstract button in the publication list, so the link goes to `/publications/#anchor`; check that the ids still exist after a CV update. `/publications/?tag=<id>` opens the publication list with that tag selected. The figures play in an endless loop, with a new random problem in every round: `lib/sector-solvers.js` solves the problems, `lib/sector-drawings.js` draws them as scenes, and `lib/sector-figures.js` plays the scenes on the page. To add a scene, write a function in `lib/sector-drawings.js` and list it under `figures` at the end of that file. After changing a solver or a scene, run `node _tools/build-sector-figures.mjs` (Node 22.7 or later) to test it and to update the still versions in `_includes/sectors/`. The small neural networks in some scenes are real: `lib/sector-networks.js` runs them, and `python3 _tools/train-sector-networks.py WORK_FOLDER` (PyTorch, about 10 minutes) trains them and writes `lib/sector-weights.js`. The maps in `lib/sector-maps.js` come from public data; `python3 _tools/build-sector-maps.py CACHE_FOLDER` downloads the data and rebuilds them.
* `_data/sponsors.yml` - Sponsor logos at the top of the Projects page, in a Korea group and a United States group. Put logo files in `images/sponsors/` (SVG where possible); a sponsor without a `logo` is shown by name.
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
