// Buttons come from the shared taxonomy; entries carry the LaTeX kitem tokens.
(function () {
    'use strict';

    function initialize() {
        var selector = document.getElementById('publication-tag-selector');
        if (!selector) return;
        var articles = document.querySelectorAll('ol.myarticles > li');
        var buttons = selector.querySelectorAll('button[data-tag]');

        function select(button) {
            var tag = button.dataset.tag;
            articles.forEach(function (article) {
                article.style.display = tag === 'all' || article.classList.contains(tag) ? '' : 'none';
            });
            buttons.forEach(function (candidate) {
                var active = candidate === button;
                candidate.classList.toggle('button-primary', active);
                candidate.setAttribute('aria-pressed', String(active));
            });
        }

        selector.addEventListener('click', function (event) {
            var button = event.target.closest('button[data-tag]');
            if (button && selector.contains(button)) select(button);
        });
        // /publications/?tag=llm opens with that tag selected; links from the Research page use it.
        var requested = new URLSearchParams(window.location.search).get('tag');
        var initial = null;
        buttons.forEach(function (candidate) {
            if (candidate.dataset.tag === requested) initial = candidate;
        });
        initial = initial || selector.querySelector('button[data-tag="all"]');
        if (initial) select(initial);

        // /publications/#kim_neuralsep points at a paper's abstract button, at the end of the
        // entry. Mark the whole entry; publications/research.css leaves room above the button.
        var target = window.location.hash ? document.getElementById(decodeURIComponent(window.location.hash.slice(1))) : null;
        var entry = target && target.closest('ol.myarticles > li');
        if (entry) {
            entry.style.display = '';
            entry.classList.add('is-linked');
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', initialize);
    } else {
        initialize();
    }
})();
