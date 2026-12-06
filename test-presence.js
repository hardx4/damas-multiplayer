// test-presence.js — Teste de integração de presença e desafios.
// Sobe o servidor numa porta de teste e exercita o fluxo completo:
// registrar -> listar disponíveis -> desafiar -> aceitar -> sala automática
// -> jogar -> liberar ao fim. Rode com: node test-presence.js
//
// O teste usa fetch (Node >= 18). Não toca no rooms.json real: o servidor
// é carregado a partir de uma cópia em /tmp.

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');

const PORT = 3456;
const BASE = `http://127.0.0.1:${PORT}`;

async function main() {
  // Copia o servidor para um diretório temporário (rooms.json isolado).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damas-presence-'));
  for (const f of ['server.js', 'checkers.js']) {
    fs.copyFileSync(path.join(__dirname, f), path.join(dir, f));
  }
  // O servidor precisa do express: aponta node_modules do projeto.
  fs.symlinkSync(path.join(__dirname, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  const app = require(path.join(dir, 'server.js'));
  const srv = await new Promise((resolve) => {
    const s = app.listen(PORT, '127.0.0.1', () => resolve(s));
  });

  let n = 0;
  const ok = (label) => console.log(`ok ${++n} - ${label}`);
  try {
    const j = async (method, url, body) => {
      const res = await fetch(`${BASE}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      return { status: res.status, data };
    };

    // 1. health com os novos campos
    let r = await j('GET', '/health');
    assert.equal(r.status, 200);
    assert.equal(r.data.ok, true);
    assert.equal(typeof r.data.players, 'number');
    assert.equal(typeof r.data.challenges, 'number');
    ok('health responde com players/challenges');

    // 2. registra Ana e Beto
    const ana = await j('POST', '/presence', { name: 'Ana' });
    assert.equal(ana.status, 201);
    assert.equal(ana.data.name, 'Ana');
    const beto = await j('POST', '/presence', { name: 'Beto' });
    assert.equal(beto.status, 201);
    ok('registro de presença cria playerId + token');

    // 3. lista mostra os dois disponíveis
    r = await j('GET', '/presence');
    assert.equal(r.status, 200);
    const names = Object.fromEntries(r.data.players.map((p) => [p.name, p.status]));
    assert.equal(names.Ana, 'available');
    assert.equal(names.Beto, 'available');
    ok('presença lista Ana e Beto disponíveis');

    // 4. heartbeat com token errado -> 404
    r = await j('POST', '/presence/heartbeat', { playerId: ana.data.playerId, token: 'errado', status: 'busy' });
    assert.equal(r.status, 404);
    assert.equal(r.data.error, 'player-not-found');
    ok('heartbeat com token errado é rejeitado');

    // 5. Ana desafia Beto
    r = await j('POST', '/challenges', { fromPlayerId: ana.data.playerId, token: ana.data.token, toPlayerId: beto.data.playerId });
    assert.equal(r.status, 201);
    assert.equal(r.data.status, 'pending');
    const challengeId = r.data.challengeId;
    ok('desafio criado (pending)');

    // 6. Beto vê o desafio recebido
    r = await j('GET', `/challenges?playerId=${beto.data.playerId}&token=${beto.data.token}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.incoming.length, 1);
    assert.equal(r.data.incoming[0].fromName, 'Ana');
    ok('desafiado vê o desafio em incoming');

    // 7. Ana vê o desafio enviado
    r = await j('GET', `/challenges?playerId=${ana.data.playerId}&token=${ana.data.token}`);
    assert.equal(r.data.outgoing.length, 1);
    assert.equal(r.data.outgoing[0].toName, 'Beto');
    assert.equal(r.data.outgoing[0].status, 'pending');
    ok('desafiante vê o desafio em outgoing');

    // 8. Beto aceita -> sala automática, ele de pretas
    r = await j('POST', `/challenges/${challengeId}/respond`, { playerId: beto.data.playerId, token: beto.data.token, accept: true });
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'accepted');
    assert.equal(r.data.room.color, 'black');
    assert.equal(r.data.room.state.status, 'playing');
    const code = r.data.room.code;
    const tokenB = r.data.room.token;
    ok('aceite cria a sala automaticamente (desafiado de pretas)');

    // 9. Ana lê o resultado: sala + token de brancas
    r = await j('GET', `/challenges?playerId=${ana.data.playerId}&token=${ana.data.token}`);
    assert.equal(r.data.outgoing[0].status, 'accepted');
    assert.equal(r.data.outgoing[0].room.code, code);
    assert.equal(r.data.outgoing[0].room.color, 'white');
    const tokenW = r.data.outgoing[0].room.token;
    ok('desafiante recebe a sala e o token de brancas');

    // 10. Ana (brancas) joga c3-d4 na sala automática
    r = await j('POST', `/rooms/${code}/move`, { token: tokenW, path: ['c3', 'd4'] });
    assert.equal(r.status, 200);
    assert.equal(r.data.state.turn, 'black');
    ok('lance na sala do desafio funciona e troca o turno');

    // 11. presença mostra os dois ocupados
    r = await j('GET', '/presence');
    const busy = Object.fromEntries(r.data.players.map((p) => [p.name, p.status]));
    assert.equal(busy.Ana, 'busy');
    assert.equal(busy.Beto, 'busy');
    ok('jogadores em partida aparecem como ocupados');

    // 12. desafiar alguém ocupado -> 409
    r = await j('POST', '/challenges', { fromPlayerId: ana.data.playerId, token: ana.data.token, toPlayerId: beto.data.playerId });
    assert.equal(r.status, 409);
    assert.equal(r.data.error, 'player-busy');
    ok('desafio a jogador ocupado é recusado (409)');

    // 13. fluxo de recusa: Carol desafia Dan, Dan recusa
    const carol = await j('POST', '/presence', { name: 'Carol' });
    const dan = await j('POST', '/presence', { name: 'Dan' });
    r = await j('POST', '/challenges', { fromPlayerId: carol.data.playerId, token: carol.data.token, toPlayerId: dan.data.playerId });
    const cid2 = r.data.challengeId;
    r = await j('POST', `/challenges/${cid2}/respond`, { playerId: dan.data.playerId, token: dan.data.token, accept: false });
    assert.equal(r.status, 200);
    assert.equal(r.data.status, 'declined');
    r = await j('GET', `/challenges?playerId=${carol.data.playerId}&token=${carol.data.token}`);
    assert.equal(r.data.outgoing[0].status, 'declined');
    ok('recusa devolve declined para o desafiante');

    // 14. auto-desafio -> 400
    r = await j('POST', '/challenges', { fromPlayerId: carol.data.playerId, token: carol.data.token, toPlayerId: carol.data.playerId });
    assert.equal(r.status, 400);
    assert.equal(r.data.error, 'cannot-challenge-self');
    ok('auto-desafio é rejeitado (400)');

    // 15. desafio a jogador inexistente -> 404
    r = await j('POST', '/challenges', { fromPlayerId: carol.data.playerId, token: carol.data.token, toPlayerId: 'p_inexistente' });
    assert.equal(r.status, 404);
    ok('desafio a jogador inexistente é rejeitado (404)');

    // 16. Beto desiste -> sala termina e os dois voltam a disponíveis
    r = await j('POST', `/rooms/${code}/resign`, { token: tokenB });
    assert.equal(r.status, 200);
    assert.equal(r.data.state.status, 'finished');
    r = await j('GET', '/presence');
    const free = Object.fromEntries(r.data.players.map((p) => [p.name, p.status]));
    assert.equal(free.Ana, 'available');
    assert.equal(free.Beto, 'available');
    ok('fim da partida libera os jogadores (available)');

    // 17. fluxo antigo por código continua funcionando
    r = await j('POST', '/rooms', {});
    assert.equal(r.status, 201);
    const code2 = r.data.code;
    r = await j('POST', `/rooms/${code2}/join`, {});
    assert.equal(r.status, 200);
    assert.equal(r.data.color, 'black');
    ok('fluxo antigo (criar sala + entrar com código) intacto');

    console.log(`\n${n} testes de presença/desafio passaram.`);
  } finally {
    srv.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('FALHOU:', err.message);
  process.exit(1);
});
