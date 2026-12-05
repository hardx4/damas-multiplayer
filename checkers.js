// checkers.js — Motor de damas com regras brasileiras (tabuleiro 8x8).
//
// Regras implementadas:
// - Peões andam 1 casa na diagonal para frente; capturam para frente e para trás.
// - Damas (reis) são "voadoras": andam e capturam a qualquer distância na diagonal.
// - Captura é obrigatória; havendo mais de uma opção, vale a que captura mais
//   peças (regra da maior captura). Capturas em cadeia com a mesma peça são
//   obrigatórias enquanto houver captura disponível.
// - Ao chegar na última fileira o peão vira dama; se a promoção acontece no
//   meio de uma captura, a sequência termina ali.
// - Vence quem captura todas as peças adversárias ou deixa o adversário sem
//   lance legal.
//
// Representação do tabuleiro: matriz 8x8, linha 0 no topo (casa das pretas),
// linha 7 embaixo (casa das brancas). Peças: 'b' (preta), 'B' (dama preta),
// 'w' (branca), 'W' (dama branca), null (vazia). Só casas escuras são usadas.

const SIZE = 8;

function emptyBoard() {
  return Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
}

function initialBoard() {
  const b = emptyBoard();
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < SIZE; c++)
      if ((r + c) % 2 === 1) b[r][c] = 'b';
  for (let r = 5; r < SIZE; r++)
    for (let c = 0; c < SIZE; c++)
      if ((r + c) % 2 === 1) b[r][c] = 'w';
  return b;
}

const isWhite = (p) => p === 'w' || p === 'W';
const isBlack = (p) => p === 'b' || p === 'B';
const isKing = (p) => p === 'W' || p === 'B';
const isEnemy = (p, color) => !!p && (color === 'white' ? isBlack(p) : isWhite(p));
const inBounds = (r, c) => r >= 0 && r < SIZE && c >= 0 && c < SIZE;
const clone = (b) => b.map((row) => row.slice());

const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];

// Capturas simples possíveis a partir de (r, c) no tabuleiro `b`.
// `removed` é um Set de "r,c" com as peças já capturadas nesta sequência
// (elas contam como casas vazias). Retorna [{ to: [r, c], captured: [r, c] }].
function singleCaptures(b, r, c, color, removed) {
  const piece = b[r][c];
  const out = [];
  if (!piece) return out;

  if (isKing(piece)) {
    for (const [dr, dc] of DIRS) {
      let rr = r + dr;
      let cc = c + dc;
      let enemy = null;
      while (inBounds(rr, cc)) {
        const p = b[rr][cc];
        const key = rr + ',' + cc;
        const gone = !!p && removed.has(key);
        if (enemy) {
          if (p && !gone) break; // outra peça bloqueia o pouso
          out.push({ to: [rr, cc], captured: enemy });
        } else if (p && !gone) {
          if (isEnemy(p, color)) enemy = [rr, cc];
          else break; // peça própria bloqueia
        }
        rr += dr;
        cc += dc;
      }
    }
  } else {
    for (const [dr, dc] of DIRS) {
      const mr = r + dr;
      const mc = c + dc;
      const lr = r + 2 * dr;
      const lc = c + 2 * dc;
      if (!inBounds(lr, lc)) continue;
      const mid = b[mr][mc];
      const land = b[lr][lc];
      const landKey = lr + ',' + lc;
      if (
        mid && isEnemy(mid, color) && !removed.has(mr + ',' + mc) &&
        (!land || removed.has(landKey))
      ) {
        out.push({ to: [lr, lc], captured: [mr, mc] });
      }
    }
  }
  return out;
}

// Todas as sequências de captura possíveis com a peça em (r, c).
// Retorna [{ path: [[r, c], ...], captured: [[r, c], ...] }].
function captureSequences(b, r, c, color) {
  const results = [];
  function dfs(board, cr, cc, path, captured, removed) {
    const caps = singleCaptures(board, cr, cc, color, removed);
    if (caps.length === 0) {
      if (captured.length > 0) results.push({ path: path.slice(), captured: captured.slice() });
      return;
    }
    for (const cap of caps) {
      const [tr, tc] = cap.to;
      const [er, ec] = cap.captured;
      const nb = clone(board);
      const piece = nb[cr][cc];
      nb[cr][cc] = null;
      nb[tr][tc] = piece;
      const nremoved = new Set(removed);
      nremoved.add(er + ',' + ec);
      const ncaptured = captured.concat([cap.captured]);
      const npath = path.concat([[tr, tc]]);
      // Promoção no meio da captura encerra a sequência.
      const lastRow = color === 'white' ? 0 : SIZE - 1;
      if (!isKing(piece) && tr === lastRow) {
        results.push({ path: npath, captured: ncaptured });
        continue;
      }
      dfs(nb, tr, tc, npath, ncaptured, nremoved);
    }
  }
  dfs(b, r, c, [[r, c]], [], new Set());
  return results;
}

// Todos os lances legais de `color` ('white' | 'black') no tabuleiro.
// Cada lance: { path: [[r, c], ...], captured: [[r, c], ...] }.
function legalMoves(board, color) {
  const caps = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const p = board[r][c];
      if (p && (color === 'white' ? isWhite(p) : isBlack(p))) {
        caps.push(...captureSequences(board, r, c, color));
      }
    }
  }
  if (caps.length > 0) {
    // Regra da maior captura: só valem as sequências com mais peças capturadas.
    const max = Math.max(...caps.map((m) => m.captured.length));
    return caps.filter((m) => m.captured.length === max);
  }

  const moves = [];
  for (let r = 0; r < SIZE; r++) {
    for (let c = 0; c < SIZE; c++) {
      const p = board[r][c];
      if (!p || (color === 'white' ? !isWhite(p) : !isBlack(p))) continue;
      if (isKing(p)) {
        for (const [dr, dc] of DIRS) {
          let rr = r + dr;
          let cc = c + dc;
          while (inBounds(rr, cc) && !board[rr][cc]) {
            moves.push({ path: [[r, c], [rr, cc]], captured: [] });
            rr += dr;
            cc += dc;
          }
        }
      } else {
        const dr = color === 'white' ? -1 : 1;
        for (const dc of [-1, 1]) {
          const rr = r + dr;
          const cc = c + dc;
          if (inBounds(rr, cc) && !board[rr][cc]) {
            moves.push({ path: [[r, c], [rr, cc]], captured: [] });
          }
        }
      }
    }
  }
  return moves;
}

// Aplica um lance legal e devolve o novo tabuleiro (sem alterar o original).
function applyMove(board, move) {
  const b = clone(board);
  const [fr, fc] = move.path[0];
  const [tr, tc] = move.path[move.path.length - 1];
  const piece = b[fr][fc];
  b[fr][fc] = null;
  for (const [er, ec] of move.captured) b[er][ec] = null;
  let final = piece;
  if (piece === 'w' && tr === 0) final = 'W';
  if (piece === 'b' && tr === SIZE - 1) final = 'B';
  b[tr][tc] = final;
  return b;
}

function countPieces(board, color) {
  let n = 0;
  for (const row of board)
    for (const p of row)
      if (p && (color === 'white' ? isWhite(p) : isBlack(p))) n++;
  return n;
}

// Resultado do jogo para quem tem a vez (`turn`): null se segue em jogo,
// ou { winner: 'white' | 'black', reason: 'captured-all' | 'no-moves' }.
function gameResult(board, turn) {
  const opp = turn === 'white' ? 'black' : 'white';
  if (countPieces(board, opp) === 0) return { winner: turn, reason: 'captured-all' };
  if (countPieces(board, turn) === 0) return { winner: opp, reason: 'captured-all' };
  if (legalMoves(board, turn).length === 0) return { winner: opp, reason: 'no-moves' };
  return null;
}

// Notação algébrica: coluna a–h, fileira 1–8 (fileira 1 = linha 7).
function toAlgebraic([r, c]) {
  return 'abcdefgh'[c] + String(SIZE - r);
}

function fromAlgebraic(s) {
  if (typeof s !== 'string' || s.length !== 2) return null;
  const c = 'abcdefgh'.indexOf(s[0].toLowerCase());
  const r = SIZE - parseInt(s[1], 10);
  if (c < 0 || Number.isNaN(r) || r < 0 || r >= SIZE) return null;
  return [r, c];
}

module.exports = {
  SIZE,
  emptyBoard,
  initialBoard,
  legalMoves,
  applyMove,
  gameResult,
  countPieces,
  toAlgebraic,
  fromAlgebraic,
};
