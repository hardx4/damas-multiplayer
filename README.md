# damas-multiplayer

Servidor multiplayer do jogo de damas (regras brasileiras, tabuleiro 8×8).
Ele gerencia salas de 2 jogadores: um cria a sala (brancas) e o outro entra
com o código (pretas). O servidor valida cada lance com o motor de regras
(`checkers.js`) e guarda o estado da partida. Os clientes consultam o estado
por polling — damas é por turnos, não precisa de tempo real.

**Presença e desafios:** quem está com o jogo aberto aparece como
disponível para os outros, sem precisar criar sala. Um jogador pode desafiar
outro pelo nome; se o desafiado aceitar, a sala é criada automaticamente
para os dois (desafiante de brancas, desafiado de pretas) e a partida começa.
Jogadores em partida (local ou online) aparecem como ocupados e não podem
ser desafiados.

## Regras implementadas

- Peões andam 1 casa na diagonal para frente; capturam para frente e para trás.
- Damas são "voadoras": andam e capturam a qualquer distância na diagonal.
- Captura é obrigatória; havendo mais de uma opção, vale a que captura mais
  peças (regra da maior captura). Capturas em cadeia são obrigatórias.
- Ao chegar na última fileira o peão vira dama; se a promoção acontece no
  meio de uma captura, a sequência termina ali.
- Vence quem captura todas as peças adversárias ou deixa o adversário sem
  lance legal.

## API

| Método | Rota | Descrição |
| ------ | ---- | --------- |
| GET | `/health` | `{ ok: true, rooms: N, players: N, challenges: N }` |
| POST | `/rooms` | Cria sala. Retorna `{ code, token, color: "white", state }` |
| POST | `/rooms/:code/join` | Entra na sala. Retorna `{ token, color: "black", state }` |
| GET | `/rooms/:code` | Estado público da sala |
| POST | `/rooms/:code/move` | `{ token, path: ["c3", "e5", ...] }` — lance em notação algébrica |
| POST | `/rooms/:code/resign` | `{ token }` — desiste da partida |
| POST | `/presence` | `{ name }` — registra o jogador; retorna `{ playerId, token, name }` |
| POST | `/presence/heartbeat` | `{ playerId, token, status: "available" \| "busy" }` — mantém a presença (a cada ~15s; some após 45s sem heartbeat) |
| GET | `/presence` | Jogadores online: `{ players: [{ id, name, status }] }` |
| POST | `/challenges` | `{ fromPlayerId, token, toPlayerId }` — desafia; retorna `{ challengeId, status: "pending" }` (expira em 60s sem resposta) |
| GET | `/challenges?playerId&token` | `{ incoming: [...], outgoing: [...] }` — desafios recebidos e enviados (o enviado aceito traz `room: { code, token, color: "white", state }`) |
| POST | `/challenges/:id/respond` | `{ playerId, token, accept: bool }` — aceito: `{ status: "accepted", room: { code, token, color: "black", state } }`; recusado: `{ status: "declined" }` |

O `token` identifica o jogador (não compartilhe o do adversário). O `code`
da sala tem 6 caracteres e é o que o segundo jogador usa para entrar.

O `state` contém: `code`, `status` (`waiting` | `playing` | `finished`),
`turn` (`white` | `black`), `board` (matriz 8×8 com `w`/`W`/`b`/`B`/`null`),
`players`, `moves`, `winner`, `reason`.

Erros: `room-not-found` (404), `room-full` (409), `bad-token` (403),
`not-your-turn` (409), `not-playing` (409), `bad-path`/`bad-square` (400),
`illegal-move` (422), `player-not-found` (404), `player-busy` (409),
`challenge-exists` (409), `challenge-not-found` (404),
`challenge-closed` (409), `cannot-challenge-self` (400), `not-yours` (403).

## Rodar localmente

```bash
npm install
npm test     # testes do motor de regras + testes de presença/desafios
npm start    # servidor na porta 3000 (ou $PORT)
```

## Deploy na Railway

1. Crie um projeto na Railway e escolha **Deploy from GitHub Repo**,
   apontando para este repositório.
2. A Railway detecta o Node.js sozinha e roda `npm start`. A variável
   `PORT` é fornecida pela Railway — não precisa configurar nada.
3. Ao terminar, a Railway mostra um domínio público (ex.:
   `damas-multiplayer.up.railway.app`). É essa URL que o jogo usa como
   endereço do servidor multiplayer.

## Notas

- As salas ficam em memória e em `rooms.json` (snapshot a cada mudança), que
  é restaurado ao subir o servidor. Reinícios da máquina sem volume
  persistente perdem as salas — para partidas casuais, basta criar outra.
- Presença e desafios ficam **só em memória** (não vão para o `rooms.json`):
  se o servidor reiniciar, os jogadores somem da lista e reaparecem ao
  reabrir o jogo; desafios pendentes se perdem.
- O CORS está aberto para qualquer origem. Se quiser restringir aos seus
  jogos, ajuste a configuração do `cors()` em `server.js`.
- O nome de exibição da presença é visível para qualquer pessoa que consultar
  o servidor — use um apelido se preferir não expor o nome real.
