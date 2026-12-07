String.prototype.replaceAll = function(search, replacement) {
    var target = this;
    return target.split(search).join(replacement);
};

// Recent publications count more: a keyword's weight halves every
// HALF_LIFE_YEARS years of the publication's age. Preprints count as this year.
var HALF_LIFE_YEARS = 5;
var CURRENT_YEAR = new Date().getFullYear();

function publicationAge(element) {
    var item = element.closest('li');
    if (!item || item.classList.contains('preprint')) {
      return 0;
    }
    for (var i = 0; i < item.classList.length; i++) {
      if (/^(19|20)\d{2}$/.test(item.classList[i])) {
        return Math.max(0, CURRENT_YEAR - parseInt(item.classList[i], 10));
      }
    }
    return 0;
}

function publicationWeight(element) {
    return Math.pow(0.5, publicationAge(element) / HALF_LIFE_YEARS);
}

// entries: [{ text: "keyword; keyword", weight: number }]
function wordFreq(entries) {
    var stopwords = ["a","all","am","an","and","any","are","aren't","as","at","be","because","been","before","being","below","between","both","but","by","can't","cannot","could","couldn't","did","didn't","do","does","doesn't","doing","don't","down","during","each","few","for","from","further","had","hadn't","has","hasn't","have","haven't","having","he","he'd","he'll","he's","her","here","here's","hers","herself","him","himself","his","how","how's","i","i'd","i'll","i'm","i've","if","in","into","is","isn't","it","it's","its","itself","let's","me","more","most","mustn't","my","myself","no","nor","not","of","off","on","once","only","or","other","ought","our","ours","ourselves","out","over","own","same","shan't","she","she'd","she'll","she's","should","shouldn't","so","some","such","than","that","that's","the","their","theirs","them","themselves","then","there","there's","these","they","they'd","they'll","they're","they've","this","those","through","to","too","under","until","up","very","was","wasn't","we","we'd","we'll","we're","we've","were","weren't","what","what's","when","when's","where","where's","which","while","who","who's","whom","why","why's","with","won't","would","wouldn't","you","you'd","you'll","you're","you've","your","yours","yourself","yourselves"];

    var stopwords_sub = ["the", "in"];

    var freqMap = {};
    entries.forEach(function(entry) {
      var str1 = entry.text.replace(new RegExp('\\b('+stopwords_sub.join('|')+')\\b', 'g'), '');
      str1 = str1.replaceAll('hazardous materials', 'hazmat');
      str1 = str1.replaceAll('hazardous material', 'hazmat');
      str1 = str1.replaceAll('hazardous-materials', 'hazmat');
      str1 = str1.replaceAll('hazardous-material', 'hazmat');
      str1 = str1.replaceAll('vehicles', 'vehicle');
      str1 = str1.replaceAll(';', '');
      str1 = str1.replaceAll(',', '');
      str1 = str1.replaceAll('(', '');
      str1 = str1.replaceAll(')', '');

      str1.split(/\s/).forEach(function(w) {
        w = w.replace(",", "");
        w = w.replace("(", "");
        w = w.replace(")", "");
        w = w.replace("'s", "");
        w = w.replace(";", "");
        w = w.replace(",", "");
        w = w.toLowerCase();
        if (w === "") {
          return;
        }
        w = w.replace("nash", "Nash");
        w = w.replace("cournot", "Cournot");
        w = w.replace("stackelberg", "Stackelberg");
        w = w.replace("markov", "Markov");
        w = w.replace("kalman", "Kalman");
        w = w.replace("hilbert", "Hilbert");
        w = w.replace("korean", "Korean");
        w = w.replace("monte", "Monte");
        w = w.replace("carlo", "Carlo");
        w = w.replace("lagrangian", "Lagrangian");
        w = w.replace("chinese", "Chinese");
        w = w.replace("llm", "LLM");
        if (!freqMap[w]) {
          freqMap[w] = 0;
        }
        freqMap[w] += entry.weight;
      });
    });

    var words = [];
    for (var w in freqMap) {
      if (freqMap[w] > 0) {
        words.push({ text: w, size: Math.pow(freqMap[w], 0.5) });
      }
    }

    words.sort(function(a,b) {
      return (a.size > b.size) ? -1 : ((b.size > a.size) ? 1 : 0);
    } );

    return words;
}

var keywordEntries = [];
var keywordElements = document.getElementsByClassName('article_keywords');
for (var i = 0; i < keywordElements.length; i++) {
  keywordEntries.push({
    text: keywordElements[i].textContent,
    weight: publicationWeight(keywordElements[i])
  });
}

var words = wordFreq(keywordEntries);
console.log(JSON.stringify(words))


var width0 = 1200,
    height0 = 800,
    aspect = width0 / height0;

var light_color_pallette = ["#004191", "#BA8E3D", "#FAA914", "#4470A5", "#7A6847"];
var dark_color_pallette1 = ["#BBBBBB", "#E6986E", "#E6836E", "#E66EB6", "#E6AD6E"];
var dark_color_pallette2 = ["#5FBEEB", "#6E74E6", "#6E9AE6", "#6EE5E6", "#8F6EE6"];
// https://color.adobe.com/create/color-wheel
// KAISTDarkBlue: #004191

// Function to check if dark mode is active (works with manual toggle)
function isCurrentlyDarkMode() {
  // Check for manual theme class first
  if (document.body.classList.contains('dark-theme')) {
    return true;
  }
  if (document.body.classList.contains('light-theme')) {
    return false;
  }
  // Fall back to system preference
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function getColorPalette() {
  return isCurrentlyDarkMode() ? dark_color_pallette1 : light_color_pallette;
}

// Store the fill function for color updates
var currentFill = d3.scale.ordinal().range(getColorPalette());

d3.wordcloud()
  .size([width0, height0])
  .fill(currentFill)
  .words(words)
  .start();

// Listen for theme change events - just update colors, don't re-render
window.addEventListener('themechange', function() {
  setTimeout(function() {
    var newFill = d3.scale.ordinal().range(getColorPalette());
    d3.select("#wordcloud").selectAll("text")
      .transition()
      .duration(300)
      .style("fill", function(d) {
        return newFill(d.text.toLowerCase());
      });
  }, 50);
});



var svg_elem = document.getElementById('wordcloud'),
    container = d3.select(svg_elem.parentNode),
    targetWidth = parseInt(container.style("width")),
    targetHeight = Math.round(targetWidth / aspect);

var svg = d3.select(svg_elem);
svg.attr('width', targetWidth);
svg.attr('height', targetHeight);
// svg.attr("viewBox", "0 0 " + targetWidth + " " + targetHeight)
//   .attr("preserveAspectRatio", "xMinYMid meet");

d3.select(window)
  .on("resize", function() {
    var new_width = parseInt(container.style("width"))
    svg.attr("width", new_width);
    svg.attr("height", new_width / aspect);
  });
