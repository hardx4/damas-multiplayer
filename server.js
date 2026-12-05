// server.js — Servidor multiplayer do jogo de damas (regras brasileiras).
//
// Salas de 2 jogadores: um cria a sala (brancas) e o outro entra com o
// código (pretas). O servidor valida cada lance com o motor de regras
// (checkers.js) e guarda o estado da partida. Os clientes (espaços de damas)
// consultam o estado por polling — damas é por turnos, não precisa de
// tempo real.
//
// Endpoints:
//   GET  /health               -> { ok: true, rooms: N }
//   POST /rooms                -> cria sala; { code, token, color: 'white', state }
//   POST /rooms/:code/join     -> entra na sala; { token, color: 'black', state }
//   GET  /rooms/:code          -> estado público da sala
//   POST /rooms/:code/move     -> { token, path: ["c3","e5", ...] }
//   POST /rooms/:code/resign   -> { token }
//
// Variáveis de ambiente:
//   PORT — porta HTTP (a Railway define sozinha; padrão 3000).

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const {
  initialBoard,
  legalMoves,
  applyMove,
  gameResult,
  fromAlgebraic,
  toAlgebraic,
} = require('./checkers');

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'rooms.json');

const app = express();
app.use(cors());
app.use(express.json({ limit: '100kb' }));

// ---- Armazenamento (memória + snapshot em rooms.json a cada mudança) ----
const rooms = new Map();

function save() {
  try {
    fs.writeFileSync(DATA_FILE, JSON.stringify([...rooms.values()]));
  } catch (err) {
    console.error('falha ao salvar rooms.json:', err.message);
  }
}

function load() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    for (const room of JSON.parse(raw)) rooms.set(room.code, room);
    if (rooms.size > 0) console.log(`restauradas ${rooms.size} sala(s) de rooms.json`);
  } catch {
    // sem arquivo ou inválido: começa vazio
  }
}
load();

// ---- Utilidades ----
function publicState(room) {
  return {
    code: room.code,
    status: room.status, // 'waiting' | 'playing' | 'finished'
    turn: room.turn, // 'white' | 'black'
    board: room.board,
    players: { white: !!room.players.white, black: !!room.players.black },
    moves: room.moves,
    winner: room.winner,
    reason: room.reason,
    createdAt: room.createdAt,
  };
}

function newCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O/1/I para não confundir
  let code;
  do {
    code = Array.from({ length: 6 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function newToken() {
  return crypto.randomBytes(16).toString('hex');
}

function getRoom(req, res) {
  const room = rooms.get(String(req.params.code || '').toUpperCase());
  if (!room) {
    res.status(404).json({ error: 'room-not-found' });
    return null;
  }
  return room;
}

function colorOf(room, token) {
  if (room.players.white && room.players.white.token === token) return 'white';
  if (room.players.black && room.players.black.token === token) return 'black';
  return null;
}

// ---- Rotas ----
app.get('/health', (req, res) => {
  res.json({ ok: true, rooms: rooms.size });
});

app.post('/rooms', (req, res) => {
  const code = newCode();
  const token = newToken();
  const room = {
    code,
    status: 'waiting',
    turn: 'white',
    board: initialBoard(),
    players: { white: { token, joinedAt: Date.now() }, black: null },
    moves: [],
    winner: null,
    reason: null,
    createdAt: Date.now(),
  };
  rooms.set(code, room);
  save();
  res.status(201).json({ code, token, color: 'white', state: publicState(room) });
});

app.post('/rooms/:code/join', (req, res) => {
  const room = getRoom(req, res);
  if (!room) return;
  if (room.players.black) return res.status(409).json({ error: 'room-full' });
  const token = newToken();
  room.players.black = { token, joinedAt: Date.now() };
  room.status = 'playing';
  save();
  res.json({ token, color: 'black', state: publicState(room) });
});

app.get('/rooms/:code', (req, res) => {
  const room = getRoom(req, res);
  if (!room) return;
  res.json(publicState(room));
});

app.post('/rooms/:code/move', (req, res) => {
  const room = getRoom(req, res);
  if (!room) return;
  if (room.status !== 'playing') {
    return res.status(409).json({ error: 'not-playing', state: publicState(room) });
  }
  const { token, path: pathArg } = req.body || {};
  const color = colorOf(room, token);
  if (!color) return res.status(403).json({ error: 'bad-token' });
  if (color !== room.turn) {
    return res.status(409).json({ error: 'not-your-turn', state: publicState(room) });
  }
  if (!Array.isArray(pathArg) || pathArg.length < 2) {
    return res.status(400).json({ error: 'bad-path' });
  }
  const coords = pathArg.map(fromAlgebraic);
  if (coords.some((x) => !x)) return res.status(400).json({ error: 'bad-square' });

  const legal = legalMoves(room.board, color);
  const match = legal.find((m) => JSON.stringify(m.path) === JSON.stringify(coords));
  if (!match) {
    return res.status(422).json({ error: 'illegal-move', state: publicState(room) });
  }

  room.board = applyMove(room.board, match);
  room.moves.push({
    by: color,
    path: pathArg,
    captured: match.captured.map(toAlgebraic),
    at: Date.now(),
  });
  room.turn = color === 'white' ? 'black' : 'white';
  const result = gameResult(room.board, room.turn);
  if (result) {
    room.status = 'finished';
    room.winner = result.winner;
    room.reason = result.reason;
  }
  save();
  res.json({ state: publicState(room) });
});

app.post('/rooms/:code/resign', (req, res) => {
  const room = getRoom(req, res);
  if (!room) return;
  const { token } = req.body || {};
  const color = colorOf(room, token);
  if (!color) return res.status(403).json({ error: 'bad-token' });
  if (room.status !== 'playing') {
    return res.status(409).json({ error: 'not-playing', state: publicState(room) });
  }
  room.status = 'finished';
  room.winner = color === 'white' ? 'black' : 'white';
  room.reason = 'resign';
  save();
  res.json({ state: publicState(room) });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`damas-multiplayer ouvindo na porta ${PORT}`);
});
