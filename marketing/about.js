/* Pente — About page behaviour: a scripted demo game, two rule puzzles,
   the five-stone section rail and scroll reveals. No dependencies. */
(function () {
  'use strict';

  var BLACK = 1;
  var WHITE = 2;
  var DIRS = [[0, 1], [1, 0], [1, 1], [1, -1]];
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- a tiny Pente rules engine (same rules as the game) ---------- */

  function Position(rows, cols) {
    this.rows = rows;
    this.cols = cols;
    this.grid = [];
    for (var r = 0; r < rows; r++) {
      this.grid.push(new Array(cols).fill(0));
    }
  }

  Position.prototype.at = function (r, c) {
    if (r < 0 || c < 0 || r >= this.rows || c >= this.cols) return -1;
    return this.grid[r][c];
  };

  /* Places a stone; returns the list of captured [r, c] cells. */
  Position.prototype.play = function (r, c, player) {
    var foe = player === BLACK ? WHITE : BLACK;
    var taken = [];
    this.grid[r][c] = player;
    for (var d = 0; d < DIRS.length; d++) {
      for (var sign = -1; sign <= 1; sign += 2) {
        var dr = DIRS[d][0] * sign;
        var dc = DIRS[d][1] * sign;
        if (
          this.at(r + dr, c + dc) === foe &&
          this.at(r + 2 * dr, c + 2 * dc) === foe &&
          this.at(r + 3 * dr, c + 3 * dc) === player
        ) {
          this.grid[r + dr][c + dc] = 0;
          this.grid[r + 2 * dr][c + 2 * dc] = 0;
          taken.push([r + dr, c + dc], [r + 2 * dr, c + 2 * dc]);
        }
      }
    }
    return taken;
  };

  /* Returns the cells of a line of five or more through (r, c), or null. */
  Position.prototype.lineThrough = function (r, c) {
    var player = this.at(r, c);
    for (var d = 0; d < DIRS.length; d++) {
      var line = [[r, c]];
      for (var sign = -1; sign <= 1; sign += 2) {
        var i = 1;
        while (this.at(r + DIRS[d][0] * i * sign, c + DIRS[d][1] * i * sign) === player) {
          line.push([r + DIRS[d][0] * i * sign, c + DIRS[d][1] * i * sign]);
          i++;
        }
      }
      if (line.length >= 5) return line;
    }
    return null;
  };

  /* ---------- board rendering ---------- */

  function setupBoard(el) {
    el.style.setProperty('--cols', el.dataset.cols);
    el.style.setProperty('--rows', el.dataset.rows);
  }

  function stoneEl(player, animate) {
    var s = document.createElement('span');
    s.className = 'stone ' + (player === BLACK ? 'black' : 'white') + (animate ? ' drop' : '');
    return s;
  }

  function removeStone(el, animate) {
    if (!el) return;
    if (!animate || reduceMotion.matches) {
      el.remove();
      return;
    }
    el.classList.remove('drop');
    el.classList.add('taken');
    el.addEventListener('animationend', function () { el.remove(); }, { once: true });
  }

  /* ---------- hero: scripted example game ---------- */

  var DEMO = [
    [5, 6, 'Black opens'],
    [4, 6, 'White answers'],
    [5, 7, 'Black builds'],
    [3, 6, 'White makes a pair'],
    [2, 6, 'Black flanks it: pair captured'],
    [6, 7, 'White regroups'],
    [5, 8, 'Three in a row'],
    [4, 8, 'White looks elsewhere'],
    [5, 9, 'Four, open at both ends'],
    [5, 5, 'White blocks one end'],
    [5, 10, 'Five in a row. Black wins.']
  ];

  function initDemo() {
    var board = document.getElementById('demoBoard');
    var caption = document.getElementById('demoCaption');
    var toggle = document.getElementById('demoToggle');
    if (!board || !caption || !toggle) return;
    setupBoard(board);

    var rows = +board.dataset.rows;
    var cols = +board.dataset.cols;
    var pos, stones, step, timer, playing = false;

    function key(r, c) { return r + ':' + c; }

    function clear() {
      board.textContent = '';
      pos = new Position(rows, cols);
      stones = {};
      step = 0;
    }

    function place(r, c, player, animate) {
      var s = stoneEl(player, animate);
      s.style.gridRow = String(r + 1);
      s.style.gridColumn = String(c + 1);
      board.appendChild(s);
      stones[key(r, c)] = s;
      var taken = pos.play(r, c, player);
      taken.forEach(function (cell) {
        removeStone(stones[key(cell[0], cell[1])], animate);
        delete stones[key(cell[0], cell[1])];
      });
      var line = pos.lineThrough(r, c);
      if (line) {
        line.forEach(function (cell) { stones[key(cell[0], cell[1])].classList.add('win'); });
      }
    }

    function advance(animate) {
      var move = DEMO[step];
      place(move[0], move[1], step % 2 === 0 ? BLACK : WHITE, animate);
      caption.textContent = (step + 1) + ' / ' + DEMO.length + '  ' + move[2];
      step++;
    }

    function setPlaying(on) {
      playing = on;
      clearTimeout(timer);
      toggle.textContent = on ? 'Pause' : (step >= DEMO.length ? 'Replay' : 'Play');
      if (on) tick();
    }

    function tick() {
      if (!playing) return;
      if (step >= DEMO.length) {
        setPlaying(false);
        return;
      }
      advance(true);
      timer = setTimeout(tick, step === 5 ? 1500 : 1000);
    }

    function showFinal() {
      clear();
      while (step < DEMO.length) advance(false);
      caption.textContent = 'Scripted example: Black takes a pair, then makes five';
      toggle.textContent = 'Replay';
    }

    toggle.hidden = false;
    toggle.addEventListener('click', function () {
      if (playing) {
        setPlaying(false);
      } else {
        if (step >= DEMO.length) clear();
        setPlaying(true);
      }
    });

    if (reduceMotion.matches) {
      showFinal();
    } else {
      clear();
      timer = setTimeout(function () { setPlaying(true); }, 700);
    }

    /* Stop animating while the tab is hidden. */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && playing) setPlaying(false);
    });
  }

  /* ---------- puzzles ---------- */

  var PUZZLES = {
    capture: {
      black: [[3, 1], [5, 4], [1, 2]],
      white: [[3, 2], [3, 3], [2, 5], [4, 1]],
      solved: function (result) { return result.taken.length > 0; },
      good: 'Captured. The pair comes off and you are one fifth of the way to winning.',
      off: 'No capture there. The pair needs one of your stones at each end.'
    },
    five: {
      black: [[1, 1], [2, 2], [4, 4], [5, 5], [2, 4]],
      white: [[1, 2], [4, 3], [3, 5], [5, 2]],
      solved: function (result) { return !!result.line; },
      good: 'Five in a row. Diagonals count, and that is the game.',
      off: 'Not five yet. Look for the gap in a line that is already four long.'
    }
  };

  function initPuzzle(root) {
    var spec = PUZZLES[root.dataset.puzzle];
    var board = root.querySelector('.board');
    var say = root.querySelector('.puzzle-say');
    var reset = root.querySelector('.puzzle-reset');
    if (!spec || !board || !say || !reset) return;
    setupBoard(board);

    var rows = +board.dataset.rows;
    var cols = +board.dataset.cols;
    var pos, cells, busy, solved;

    function label(r, c) {
      var v = pos.at(r, c);
      return 'Row ' + (r + 1) + ', column ' + (c + 1) + ', ' +
        (v === BLACK ? 'black stone' : v === WHITE ? 'white stone' : 'empty');
    }

    function refresh(r, c) {
      var cell = cells[r][c];
      var filled = pos.at(r, c) !== 0;
      cell.setAttribute('aria-label', label(r, c));
      if (filled || solved) cell.setAttribute('aria-disabled', 'true');
      else cell.removeAttribute('aria-disabled');
    }

    function refreshAll() {
      for (var r = 0; r < rows; r++) for (var c = 0; c < cols; c++) refresh(r, c);
    }

    function put(r, c, player, animate) {
      cells[r][c].textContent = '';
      cells[r][c].appendChild(stoneEl(player, animate));
    }

    function focusCell(r, c) {
      r = Math.max(0, Math.min(rows - 1, r));
      c = Math.max(0, Math.min(cols - 1, c));
      board.querySelector('[tabindex="0"]').tabIndex = -1;
      cells[r][c].tabIndex = 0;
      cells[r][c].focus();
    }

    function build() {
      board.textContent = '';
      pos = new Position(rows, cols);
      cells = [];
      busy = false;
      solved = false;
      root.classList.remove('is-solved');
      say.textContent = '';
      say.className = 'puzzle-say';
      reset.hidden = true;

      for (var r = 0; r < rows; r++) {
        cells.push([]);
        for (var c = 0; c < cols; c++) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'pz-cell';
          b.tabIndex = -1;
          b.dataset.r = r;
          b.dataset.c = c;
          board.appendChild(b);
          cells[r].push(b);
        }
      }
      spec.black.forEach(function (p) { pos.grid[p[0]][p[1]] = BLACK; put(p[0], p[1], BLACK, false); });
      spec.white.forEach(function (p) { pos.grid[p[0]][p[1]] = WHITE; put(p[0], p[1], WHITE, false); });
      cells[3][3].tabIndex = 0;
      refreshAll();
    }

    function attempt(r, c) {
      if (busy || solved || pos.at(r, c) !== 0) return;
      put(r, c, BLACK, true);
      var taken = pos.play(r, c, BLACK);
      var line = pos.lineThrough(r, c);

      if (spec.solved({ taken: taken, line: line })) {
        solved = true;
        root.classList.add('is-solved');
        taken.forEach(function (cell) { removeStone(cells[cell[0]][cell[1]].firstChild, true); });
        if (line) {
          line.forEach(function (cell) { cells[cell[0]][cell[1]].firstChild.classList.add('win'); });
        }
        say.textContent = spec.good;
        say.className = 'puzzle-say is-good';
        reset.hidden = false;
        refreshAll();
        return;
      }

      busy = true;
      say.textContent = spec.off;
      say.className = 'puzzle-say is-off';
      setTimeout(function () {
        pos.grid[r][c] = 0;
        cells[r][c].textContent = '';
        refresh(r, c);
        busy = false;
      }, 900);
    }

    board.addEventListener('click', function (e) {
      var cell = e.target.closest('.pz-cell');
      if (cell) attempt(+cell.dataset.r, +cell.dataset.c);
    });

    board.addEventListener('keydown', function (e) {
      var cell = e.target.closest('.pz-cell');
      if (!cell) return;
      var r = +cell.dataset.r;
      var c = +cell.dataset.c;
      var moves = {
        ArrowUp: [r - 1, c], ArrowDown: [r + 1, c], ArrowLeft: [r, c - 1], ArrowRight: [r, c + 1],
        Home: [r, 0], End: [r, cols - 1]
      };
      if (moves[e.key]) {
        e.preventDefault();
        focusCell(moves[e.key][0], moves[e.key][1]);
      }
    });

    reset.addEventListener('click', function () {
      build();
      cells[3][3].focus();
    });

    build();
  }

  /* ---------- five-stone rail ---------- */

  function initRail() {
    var rail = document.querySelector('.rail');
    if (!rail || !('IntersectionObserver' in window)) return;
    var links = Array.prototype.slice.call(rail.querySelectorAll('a'));
    var sections = links.map(function (a) {
      return document.getElementById(a.getAttribute('href').slice(1));
    });
    var dark = document.getElementById('connect');

    function update() {
      var mid = window.innerHeight / 2;
      var current = -1;
      sections.forEach(function (s, i) {
        if (s && s.getBoundingClientRect().top <= mid) current = i;
      });
      links.forEach(function (a, i) {
        if (i === current) a.setAttribute('aria-current', 'true');
        else a.removeAttribute('aria-current');
        a.classList.toggle('is-past', i < current);
      });
      if (dark) {
        var box = dark.getBoundingClientRect();
        rail.classList.toggle('on-dark', box.top < mid - 90 && box.bottom > mid + 90);
      }
    }

    var queued = false;
    function onScroll() {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () { queued = false; update(); });
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    update();
  }

  /* ---------- reveal on scroll (below the fold only) ---------- */

  function initReveal() {
    if (reduceMotion.matches || !('IntersectionObserver' in window)) return;
    var targets = document.querySelectorAll('.beat-body, .puzzle, .connect-head, .steps li, .under, .play h2');
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-in');
          io.unobserve(entry.target);
        }
      });
    }, { rootMargin: '0px 0px -8% 0px' });

    Array.prototype.forEach.call(targets, function (el) {
      if (el.getBoundingClientRect().top > window.innerHeight) {
        el.classList.add('will-reveal');
        io.observe(el);
      }
    });
  }

  initDemo();
  Array.prototype.forEach.call(document.querySelectorAll('.puzzle'), initPuzzle);
  initRail();
  initReveal();
})();
