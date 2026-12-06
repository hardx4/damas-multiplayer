// server.js — Servidor multiplayer do jogo de damas (regras brasileiras).
//
// Salas de 2 jogadores: um cria a sala (brancas) e o outro entra com o
// código (pretas). O servidor valida cada lance com o motor de regras
// (checkers.js) e guarda o estado da partida. Os clientes (espaços de damas)
// consultam o estado por polling — damas é por turnos, não precisa de
// tempo real.
//
// Presença e desafios: quem está com o jogo aberto aparece como disponível
// para os outros (sem precisar criar sala). Um jogador pode desafiar outro;
// se o desafiado aceitar, a sala é criada automaticamente para os dois.
//
// Endpoints:
//   GET  /health               -> { ok: true, rooms: N, players: N, challenges: N }
//   POST /rooms                -> cria sala; { code, token, color: 'white', state }
//   POST /rooms/:code/join     -> entra na sala; { token, color: 'black', state }
//   GET  /rooms/:code          -> estado público da sala
//   POST /rooms/:code/move     -> { token, path: ["c3","e5", ...] }
//   POST /rooms/:code/resign   -> { token }
//   POST /presence             -> { name } registra jogador; { playerId, token, name }
//   POST /presence/heartbeat   -> { playerId, token, status: 'available'|'busy' }
//   GET  /presence             -> { players: [{ id, name, status }] } (online, últimos 45s)
//   POST /challenges           -> { fromPlayerId, token, toPlayerId }; { challengeId, status }
//   GET  /challenges?playerId&token -> { incoming: [...], outgoing: [...] }
//   POST /challenges/:id/respond -> { playerId, token, accept: bool }
//                                aceito: { status: 'accepted', room: { code, token, color: 'black', state } }
//                                recusado: { status: 'declined' }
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

// Presença expira sem heartbeat; desafio expira sem resposta; desafio
// resolvido fica visível por um tempo para o desafiante ler o resultado.
const PRESENCE_TTL_MS = 45_000;
const CHALLENGE_TTL_MS = 60_000;
const CHALLENGE_KEEP_MS = 60_000;

const app = express();
app.use(cors());
app.use(express.json({ limit: '100kb' }));

// ---- Armazenamento (memória + snapshot em rooms.json a cada mudança) ----
// Salas persistem em rooms.json. Presença e desafios são efêmeros (só memória):
// se o servidor reiniciar, todo mundo re-registra a presença ao abrir o jogo.
const rooms = new Map();
const players = new Map(); // playerId -> { id, name, token, status, lastSeen, roomCode }
const challenges = new Map(); // id -> { id, fromId, fromName, toId, toName, status, roomCode, createdAt, expiresAt, resolvedAt }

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

function newId(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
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

// Remove jogadores sem heartbeat e expira desafios antigos.
function prune() {
  const now = Date.now();
  for (const [id, p] of players) {
    if (now - p.lastSeen > PRESENCE_TTL_MS) players.delete(id);
  }
  for (const [id, c] of challenges) {
    if (c.status === 'pending' && now > c.expiresAt) {
      c.status = 'expired';
      c.resolvedAt = now;
    }
    if (c.status !== 'pending' && now - (c.resolvedAt || c.createdAt) > CHALLENGE_KEEP_MS) {
      challenges.delete(id);
    }
  }
}
setInterval(prune, 15_000).unref();

// Ocupado = o cliente avisou (partida local ou online) ou está numa sala
// criada por desafio que ainda não terminou.
function playerIsBusy(p) {
  if (p.status === 'busy') return true;
  if (p.roomCode) {
    const room = rooms.get(p.roomCode);
    if (room && (room.status === 'playing' || room.status === 'waiting')) return true;
  }
  return false;
}

// Quando a sala termina, libera os jogadores vinculados a ela.
function releaseRoomPlayers(room) {
  for (const color of ['white', 'black']) {
    const slot = room.players[color];
    if (slot && slot.playerId) {
      const pl = players.get(slot.playerId);
      if (pl && pl.roomCode === room.code) {
        pl.roomCode = null;
        pl.status = 'available';
      }
    }
  }
}

function getPlayer(req, res, idField = 'playerId') {
  // GET usa query, POST usa body; mescla os dois (body prevalece).
  const body = { ...(req.query || {}), ...(req.body || {}) };
  const p = players.get(String(body[idField] || ''));
  if (!p || p.token !== body.token) {
    res.status(404).json({ error: 'player-not-found' });
    return null;
  }
  return p;
}

// ---- Rotas: salas ----
app.get('/health', (req, res) => {
  res.json({ ok: true, rooms: rooms.size, players: players.size, challenges: challenges.size });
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
    releaseRoomPlayers(room);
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
  releaseRoomPlayers(room);
  save();
  res.json({ state: publicState(room) });
});

// ---- Rotas: presença ----
// Registrar é efêmero: o cliente registra ao abrir o jogo online e mantém
// com heartbeat a cada ~15s. Sem heartbeat por 45s, some da lista.
app.post('/presence', (req, res) => {
  const name = String((req.body || {}).name || '').trim().slice(0, 30) || 'Jogador';
  const id = newId('p');
  const token = newToken();
  players.set(id, { id, name, token, status: 'available', lastSeen: Date.now(), roomCode: null });
  res.status(201).json({ playerId: id, token, name });
});

app.post('/presence/heartbeat', (req, res) => {
  const p = getPlayer(req, res);
  if (!p) return;
  const { status } = req.body || {};
  if (status === 'available' || status === 'busy') p.status = status;
  p.lastSeen = Date.now();
  res.json({ ok: true, status: p.status });
});

app.get('/presence', (req, res) => {
  prune();
  res.json({
    players: [...players.values()].map((p) => ({
      id: p.id,
      name: p.name,
      status: playerIsBusy(p) ? 'busy' : 'available',
    })),
  });
});

// ---- Rotas: desafios ----
app.post('/challenges', (req, res) => {
  const from = getPlayer(req, res, 'fromPlayerId');
  if (!from) return;
  const { toPlayerId } = req.body || {};
  const to = players.get(String(toPlayerId || ''));
  if (!to) return res.status(404).json({ error: 'player-not-found' });
  if (from.id === to.id) return res.status(400).json({ error: 'cannot-challenge-self' });
  prune();
  if (playerIsBusy(from) || playerIsBusy(to)) {
    return res.status(409).json({ error: 'player-busy' });
  }
  for (const c of challenges.values()) {
    if (c.status === 'pending' && c.fromId === from.id) {
      return res.status(409).json({ error: 'challenge-exists' });
    }
  }
  const now = Date.now();
  const id = newId('c');
  challenges.set(id, {
    id,
    fromId: from.id,
    fromName: from.name,
    toId: to.id,
    toName: to.name,
    status: 'pending',
    roomCode: null,
    createdAt: now,
    expiresAt: now + CHALLENGE_TTL_MS,
    resolvedAt: null,
  });
  res.status(201).json({ challengeId: id, status: 'pending' });
});

app.get('/challenges', (req, res) => {
  const p = getPlayer(req, res);
  if (!p) return;
  prune();
  p.lastSeen = Date.now();
  const incoming = [...challenges.values()]
    .filter((c) => c.toId === p.id && c.status === 'pending')
    .map((c) => ({
      id: c.id,
      fromId: c.fromId,
      fromName: c.fromName,
      status: c.status,
      createdAt: c.createdAt,
      expiresAt: c.expiresAt,
    }));
  const outgoing = [...challenges.values()]
    .filter((c) => c.fromId === p.id)
    .map((c) => {
      const out = {
        id: c.id,
        toId: c.toId,
        toName: c.toName,
        status: c.status,
        createdAt: c.createdAt,
      };
      if (c.status === 'accepted' && c.roomCode) {
        const room = rooms.get(c.roomCode);
        if (room) {
          out.room = {
            code: c.roomCode,
            token: room.players.white.token,
            color: 'white',
            state: publicState(room),
          };
        }
      }
      return out;
    });
  res.json({ incoming, outgoing });
});

app.post('/challenges/:id/respond', (req, res) => {
  const c = challenges.get(String(req.params.id || ''));
  if (!c) return res.status(404).json({ error: 'challenge-not-found' });
  const p = getPlayer(req, res);
  if (!p) return;
  if (c.toId !== p.id) return res.status(403).json({ error: 'not-yours' });
  prune();
  if (c.status !== 'pending') {
    return res.status(409).json({ error: 'challenge-closed', status: c.status });
  }
  const now = Date.now();
  if ((req.body || {}).accept === true) {
    const from = players.get(c.fromId);
    if (!from) {
      c.status = 'expired';
      c.resolvedAt = now;
      return res.status(409).json({ error: 'challenge-closed', status: 'expired' });
    }
    // Sala automática: desafiante de brancas, desafiado de pretas.
    const code = newCode();
    const tokenW = newToken();
    const tokenB = newToken();
    const room = {
      code,
      status: 'playing',
      turn: 'white',
      board: initialBoard(),
      players: {
        white: { token: tokenW, joinedAt: now, playerId: from.id },
        black: { token: tokenB, joinedAt: now, playerId: p.id },
      },
      moves: [],
      winner: null,
      reason: null,
      createdAt: now,
    };
    rooms.set(code, room);
    from.status = 'busy';
    from.roomCode = code;
    from.lastSeen = now;
    p.status = 'busy';
    p.roomCode = code;
    p.lastSeen = now;
    c.status = 'accepted';
    c.roomCode = code;
    c.resolvedAt = now;
    save();
    return res.json({
      status: 'accepted',
      room: { code, token: tokenB, color: 'black', state: publicState(room) },
    });
  }
  c.status = 'declined';
  c.resolvedAt = now;
  res.json({ status: 'declined' });
});

if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`damas-multiplayer ouvindo na porta ${PORT}`);
  });
}

module.exports = app;
