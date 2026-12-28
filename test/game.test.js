const test = require('node:test');
const assert = require('node:assert');
const { PenteGame } = require('../game.js');

const DIRECTIONS = [[0, 1], [1, 0], [1, 1], [1, -1], [0, -1], [-1, 0], [-1, -1], [-1, 1]];

// Put stones straight on the board, bypassing the rules, to set up a position
function setUp(stones, currentPlayer = 1) {
  const game = new PenteGame();
  for (const [row, col, player] of stones) {
    game.board[row][col] = player;
  }
  game.currentPlayer = currentPlayer;
  return game;
}

function assertRejected(game, ...move) {
  const before = JSON.stringify(game.getGameState());
  let moves = 0;
  game.onMove = () => moves++;
  assert.strictEqual(game.makeMove(...move), false, `accepted ${JSON.stringify(move)}`);
  assert.strictEqual(JSON.stringify(game.getGameState()), before);
  assert.strictEqual(moves, 0);
}

function finishGame(game) {
  // The starting player fills row 0 while the other plays harmless stones
  const first = game.currentPlayer;
  const second = first === 1 ? 2 : 1;
  for (let i = 0; i < 5; i++) {
    assert.ok(game.makeMove(0, i, first));
    if (i < 4) assert.ok(game.makeMove(10, i * 2, second));
  }
  assert.ok(game.gameOver);
  return first;
}

test('five in a row wins in all four directions', () => {
  for (const [dr, dc] of DIRECTIONS.slice(0, 4)) {
    const game = setUp([0, 1, 3, 4].map((i) => [5 + i * dr, 9 + i * dc, 1]));
    const results = [];
    game.onGameOver = (...args) => results.push(args);
    assert.ok(game.makeMove(5 + 2 * dr, 9 + 2 * dc, 1));
    assert.deepStrictEqual(results, [[1, 'five-in-row']]);
    assert.strictEqual(game.winner, 1);
    assert.deepStrictEqual(game.wins, { 1: 1, 2: 0 });
  }
});

test('five in a row wins at every board edge and corner', () => {
  const lines = [
    [[0, 0], [0, 1]], [[18, 14], [0, 1]], // top left, bottom right
    [[0, 0], [1, 0]], [[14, 18], [1, 0]],
    [[0, 0], [1, 1]], [[14, 14], [1, 1]],
    [[0, 18], [1, -1]], [[14, 4], [1, -1]],
  ];
  for (const [[row, col], [dr, dc]] of lines) {
    for (const last of [0, 4]) {
      const others = [0, 1, 2, 3, 4].filter((i) => i !== last);
      const game = setUp(others.map((i) => [row + i * dr, col + i * dc, 2]), 2);
      assert.ok(game.makeMove(row + last * dr, col + last * dc, 2));
      assert.strictEqual(game.winner, 2);
    }
  }
});

test('four in a row and lines wrapping round the edge do not win', () => {
  const four = setUp([[0, 0, 1], [0, 1, 1], [0, 2, 1]]);
  four.makeMove(0, 3, 1);
  assert.strictEqual(four.gameOver, false);

  const wrapped = setUp([[0, 16, 1], [0, 17, 1], [1, 0, 1], [1, 1, 1]]);
  wrapped.makeMove(0, 18, 1);
  assert.strictEqual(wrapped.gameOver, false);
});

test('six in a row counts as a win', () => {
  const game = setUp([0, 1, 2, 4, 5].map((col) => [9, col, 1]));
  game.makeMove(9, 3, 1);
  assert.strictEqual(game.winner, 1);
});

test('captures a flanked pair in all 8 directions', () => {
  for (const player of [1, 2]) {
    const opponent = 3 - player;
    for (const [dr, dc] of DIRECTIONS) {
      const game = setUp([
        [9 + dr, 9 + dc, opponent],
        [9 + 2 * dr, 9 + 2 * dc, opponent],
        [9 + 3 * dr, 9 + 3 * dc, player],
      ], player);
      let pairs = null;
      game.onMove = (row, col, by, capturedPairs) => { pairs = capturedPairs; };
      assert.ok(game.makeMove(9, 9, player));
      assert.strictEqual(game.captures[player], 1);
      assert.strictEqual(game.captures[opponent], 0);
      assert.strictEqual(pairs, 1);
      assert.strictEqual(game.board[9 + dr][9 + dc], 0);
      assert.strictEqual(game.board[9 + 2 * dr][9 + 2 * dc], 0);
      assert.strictEqual(game.board[9 + 3 * dr][9 + 3 * dc], player);
    }
  }
});

test('one move can capture two pairs', () => {
  const game = setUp([
    [9, 10, 2], [9, 11, 2], [9, 12, 1],
    [10, 9, 2], [11, 9, 2], [12, 9, 1],
  ]);
  game.makeMove(9, 9, 1);
  assert.strictEqual(game.captures[1], 2);
  assert.strictEqual(game.board.flat().filter((cell) => cell === 2).length, 0);
});

test('one or three flanked stones, or an open pair, are not captured', () => {
  for (const line of [[2, 1], [2, 2, 2, 1], [2, 2, 0], [2, 2, 2]]) {
    const game = setUp(line.map((player, i) => [9, 10 + i, player]));
    game.makeMove(9, 9, 1);
    assert.strictEqual(game.captures[1], 0, `line ${line}`);
    assert.deepStrictEqual(game.board[9].slice(10, 10 + line.length), line);
  }
});

test('a pair against the edge is not captured', () => {
  const game = setUp([[0, 0, 2], [0, 1, 2]]);
  game.makeMove(0, 2, 1);
  assert.strictEqual(game.captures[1], 0);
});

test('moving into a flanked position is safe', () => {
  const game = setUp([[9, 8, 2], [9, 9, 1], [9, 11, 2]]);
  game.makeMove(9, 10, 1);
  assert.deepStrictEqual(game.captures, { 1: 0, 2: 0 });
  assert.deepStrictEqual(game.board[9].slice(8, 12), [2, 1, 1, 2]);
});

test('the fifth captured pair wins, the fourth does not', () => {
  for (const [already, wins] of [[3, false], [4, true]]) {
    const game = setUp([[9, 10, 2], [9, 11, 2], [9, 12, 1]]);
    game.captures[1] = already;
    const results = [];
    game.onGameOver = (...args) => results.push(args);
    game.makeMove(9, 9, 1);
    assert.strictEqual(game.captures[1], already + 1);
    assert.strictEqual(game.gameOver, wins);
    assert.deepStrictEqual(results, wins ? [[1, 'captures']] : []);
  }
});

test('players must alternate, starting with player 1', () => {
  const game = new PenteGame();
  assertRejected(game, 0, 0, 2);
  assert.ok(game.makeMove(0, 0, 1));
  assertRejected(game, 0, 1, 1);
  assert.ok(game.makeMove(0, 1, 2));
  assert.strictEqual(game.currentPlayer, 1);
});

test('invalid moves are rejected without changing anything', () => {
  const game = new PenteGame();
  const bad = [-1, 19, 1.5, NaN, Infinity, '3', null, undefined, {}, [3], true];
  for (const value of bad) {
    assertRejected(game, value, 0, 1);
    assertRejected(game, 0, value, 1);
  }
  for (const player of [0, 3, -1, '1', null, undefined, true]) {
    assertRejected(game, 0, 0, player);
  }
  game.makeMove(0, 0, 1);
  assertRejected(game, 0, 0, 2); // occupied
});

test('no moves after the game is over', () => {
  const game = new PenteGame();
  finishGame(game);
  assertRejected(game, 18, 18, game.currentPlayer);
});

test('remote moves are only accepted from the opponent', () => {
  const game = new PenteGame();
  assert.strictEqual(game.applyRemoteMove(0, 0, 1), false); // no session
  game.startSession(1);
  assert.strictEqual(game.applyRemoteMove(0, 0, 1), false); // moving as me
  assert.strictEqual(game.applyRemoteMove(0, 0, 2), false); // out of turn
  assert.ok(game.makeMove(0, 0, 1));
  assert.ok(game.applyRemoteMove(0, 1, 2));
  assert.strictEqual(game.applyRemoteMove(0, 2, 2), false); // twice in a row
});

test('remote reset needs a finished game and the next game number', () => {
  const game = new PenteGame();
  game.startSession(1);
  assert.strictEqual(game.applyRemoteReset(2), false);
  finishGame(game);
  for (const number of [undefined, null, '2', 1, 3, 1.5, NaN]) {
    assert.strictEqual(game.applyRemoteReset(number), false);
  }
  assert.ok(game.gameOver);
  assert.strictEqual(game.applyRemoteReset(2), true);
  assert.strictEqual(game.gameOver, false);
  assert.strictEqual(game.applyRemoteReset(2), false); // duplicate
  assert.strictEqual(game.gameNumber, 2);
});

test('the starting player alternates and wins are kept across games', () => {
  const game = new PenteGame();
  const starters = [];
  for (let i = 0; i < 4; i++) {
    starters.push(finishGame(game));
    game.startNewGame();
    assert.ok(game.board.flat().every((cell) => cell === 0));
    assert.deepStrictEqual(game.captures, { 1: 0, 2: 0 });
    assert.strictEqual(game.winner, null);
  }
  assert.deepStrictEqual(starters, [1, 2, 1, 2]);
  assert.deepStrictEqual(game.wins, { 1: 2, 2: 2 });
});

test('a new session starts from scratch', () => {
  const game = new PenteGame();
  game.startSession(1);
  finishGame(game);
  game.startNewGame();
  game.makeMove(3, 3, 2);
  game.captures[1] = 2;
  game.startSession(2);
  assert.deepStrictEqual(game.getGameState(), {
    ...new PenteGame().getGameState(),
    myPlayerNumber: 2,
  });
});

test('a full board with no winner is a draw', () => {
  // Pairs of columns, swapping colour on every row: no five in a row anywhere
  const game = new PenteGame();
  for (let row = 0; row < 19; row++) {
    for (let col = 0; col < 19; col++) {
      game.board[row][col] = (Math.floor(col / 2) + row) % 2 === 0 ? 1 : 2;
    }
  }
  game.board[0][0] = 0;
  // Keep the last move from capturing its neighbours
  game.board[0][3] = game.board[3][0] = game.board[3][3] = 2;
  const results = [];
  game.onGameOver = (...args) => results.push(args);
  assert.ok(game.makeMove(0, 0, 1));
  assert.deepStrictEqual(results, [[null, 'draw']]);
  assert.strictEqual(game.gameOver, true);
  assert.deepStrictEqual(game.wins, { 1: 0, 2: 0 });
  game.startNewGame();
  assert.strictEqual(game.currentPlayer, 2);
});

test('touch aiming: a tap aims without playing, confirming plays the stone', () => {
  const game = new PenteGame();
  game.setMyPlayerNumber(1);
  const aims = [];
  let moves = 0;
  game.onAimChange = (aim) => aims.push(aim);
  game.onMove = () => moves++;

  assert.strictEqual(game.handleCellTap(9, 9), true);
  assert.deepStrictEqual(game.aim, { row: 9, col: 9 });
  assert.strictEqual(game.board[9][9], 0);
  assert.strictEqual(moves, 0);

  // Tapping elsewhere moves the aim
  game.handleCellTap(4, 5);
  assert.deepStrictEqual(game.aim, { row: 4, col: 5 });
  assert.strictEqual(moves, 0);

  assert.strictEqual(game.confirmAim(), true);
  assert.strictEqual(game.board[4][5], 1);
  assert.strictEqual(game.board[9][9], 0);
  assert.strictEqual(game.aim, null);
  assert.strictEqual(moves, 1);
  assert.deepStrictEqual(aims, [{ row: 9, col: 9 }, { row: 4, col: 5 }, null]);
});

test('touch aiming: cannot aim when it is not possible to play there', () => {
  const rejections = [];
  const game = new PenteGame();
  game.onRejectedClick = (reason) => rejections.push(reason);

  game.handleCellTap(9, 9); // not connected
  game.setMyPlayerNumber(2);
  game.handleCellTap(9, 9); // black moves first
  game.makeMove(9, 9, 1);
  game.handleCellTap(9, 9); // occupied
  assert.strictEqual(game.aim, null);
  assert.deepStrictEqual(rejections, ['not-connected', 'not-your-turn', 'occupied']);

  // Nothing to confirm
  assert.strictEqual(game.confirmAim(), false);
});

test('touch aiming: the aim is dropped when the game moves on', () => {
  const game = new PenteGame();
  game.setMyPlayerNumber(1);

  game.handleCellTap(3, 3);
  game.startNewGame();
  assert.strictEqual(game.aim, null);

  game.gameNumber = 1;
  game.reset();
  game.handleCellTap(3, 3);
  game.setMyPlayerNumber(null);
  assert.strictEqual(game.aim, null);
  assert.strictEqual(game.confirmAim(), false);
});
