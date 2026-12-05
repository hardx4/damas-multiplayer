// test.js — Testes do motor de damas (node --test test.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  emptyBoard,
  initialBoard,
  legalMoves,
  applyMove,
  gameResult,
  countPieces,
} = require('./checkers');

function place(board, piece, r, c) {
  board[r][c] = piece;
  return board;
}

test('posição inicial: cada lado tem 7 lances', () => {
  const b = initialBoard();
  assert.equal(legalMoves(b, 'white').length, 7);
  assert.equal(legalMoves(b, 'black').length, 7);
  assert.equal(countPieces(b, 'white'), 12);
  assert.equal(countPieces(b, 'black'), 12);
});

test('captura é obrigatória: havendo captura, lances simples somem', () => {
  const b = emptyBoard();
  place(b, 'w', 4, 3); // branca com captura sobre (3,4) -> (2,5)
  place(b, 'b', 3, 4);
  place(b, 'w', 5, 0); // outra branca com lance simples disponível
  const moves = legalMoves(b, 'white');
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].path, [[4, 3], [2, 5]]);
  assert.deepEqual(moves[0].captured, [[3, 4]]);
});

test('regra da maior captura: só vale a sequência com mais peças', () => {
  const b = emptyBoard();
  // cadeia de 2: (4,1) x (3,2) -> (2,3) x (1,4) -> (0,5)
  place(b, 'w', 4, 1);
  place(b, 'b', 3, 2);
  place(b, 'b', 1, 4);
  // captura simples isolada: (4,5) x (3,6) -> (2,7)
  place(b, 'w', 4, 5);
  place(b, 'b', 3, 6);
  const moves = legalMoves(b, 'white');
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].path, [[4, 1], [2, 3], [0, 5]]);
  assert.deepEqual(moves[0].captured, [[3, 2], [1, 4]]);
});

test('captura em cadeia aplica e remove as duas peças; peão na última fileira vira dama', () => {
  const b = emptyBoard();
  place(b, 'w', 4, 1);
  place(b, 'b', 3, 2);
  place(b, 'b', 1, 4);
  const move = legalMoves(b, 'white')[0];
  const nb = applyMove(b, move);
  assert.equal(nb[3][2], null);
  assert.equal(nb[1][4], null);
  assert.equal(nb[0][5], 'W'); // chegou na fileira 0 e promoveu
  assert.equal(countPieces(nb, 'black'), 0);
});

test('dama voadora captura à distância e pode pousar em qualquer casa além', () => {
  const b = emptyBoard();
  place(b, 'W', 5, 0);
  place(b, 'b', 3, 2);
  const moves = legalMoves(b, 'white');
  const landings = moves.map((m) => m.path[1].join(',')).sort();
  assert.deepEqual(landings, ['0,5', '1,4', '2,3']);
});

test('promoção no meio da captura encerra a sequência', () => {
  const b = emptyBoard();
  place(b, 'w', 2, 1);
  place(b, 'b', 1, 2); // captura -> (0,3), última fileira: promove e para
  place(b, 'b', 1, 4); // a dama recém-coroada poderia capturar, mas a sequência termina
  const moves = legalMoves(b, 'white');
  assert.equal(moves.length, 1);
  assert.deepEqual(moves[0].path, [[2, 1], [0, 3]]);
  assert.deepEqual(moves[0].captured, [[1, 2]]);
  const nb = applyMove(b, moves[0]);
  assert.equal(nb[0][3], 'W');
  assert.equal(nb[1][4], 'b'); // não foi capturada
});

test('partida aleatória termina sem erro e com um vencedor', () => {
  let b = initialBoard();
  let turn = 'white';
  let plies = 0;
  for (; plies < 5000; plies++) {
    const moves = legalMoves(b, turn);
    assert.ok(moves.length > 0, 'lado sem lance deveria ter perdido antes');
    const move = moves[Math.floor(Math.random() * moves.length)];
    b = applyMove(b, move);
    turn = turn === 'white' ? 'black' : 'white';
    const result = gameResult(b, turn);
    if (result) {
      assert.ok(result.winner === 'white' || result.winner === 'black');
      break;
    }
  }
  assert.ok(plies < 5000, 'partida aleatória deveria terminar');
});
