import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_BALL,
  MIN_BALL,
  ballGroup,
  cardComplete,
  findWinner,
  makeCard,
  makeCards,
  makePool,
  randomCode,
  shuffle,
} from "../js/game.js";

test("makePool contains every ball exactly once", () => {
  const pool = makePool();
  assert.equal(pool.length, MAX_BALL - MIN_BALL + 1);
  assert.equal(new Set(pool).size, pool.length);
  for (let n = MIN_BALL; n <= MAX_BALL; n += 1) assert.ok(pool.includes(n));
});

test("makePool is deterministic with an injected rng", () => {
  const rng = () => 0.42;
  assert.deepEqual(makePool(rng), makePool(rng));
});

test("makeCard returns 10 distinct numbers in range, sorted", () => {
  for (let i = 0; i < 100; i += 1) {
    const card = makeCard();
    assert.equal(card.length, 10);
    assert.equal(new Set(card).size, 10);
    for (const n of card) assert.ok(n >= MIN_BALL && n <= MAX_BALL);
    assert.deepEqual(card, [...card].sort((a, b) => a - b));
  }
});

test("makeCards returns the requested amount of cards", () => {
  assert.equal(makeCards(3).length, 3);
  assert.equal(makeCards(0).length, 0);
});

test("cardComplete is true only when every number is drawn", () => {
  const card = [3, 9, 14, 20, 25, 33, 40, 51, 62, 77];
  assert.equal(cardComplete(card, new Set(card)), true);
  assert.equal(cardComplete(card, new Set(card.slice(0, 9))), false);
});

test("findWinner reports the first completed card", () => {
  const players = [
    { id: "a", cards: [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]] },
    { id: "b", cards: [[11, 12, 13, 14, 15, 16, 17, 18, 19, 20]] },
  ];
  const drawn = Array.from({ length: 20 }, (_, i) => i + 1);
  assert.deepEqual(findWinner(players, drawn), { playerId: "a", cardIndex: 0 });
  assert.equal(findWinner(players, [1, 2, 3]), null);
});

test("findWinner skips players without cards", () => {
  const players = [
    { id: "spectator", cards: [] },
    { id: "p", cards: [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]] },
  ];
  assert.deepEqual(findWinner(players, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), { playerId: "p", cardIndex: 0 });
});

test("randomCode uses the unambiguous alphabet", () => {
  for (let i = 0; i < 30; i += 1) {
    const code = randomCode(5);
    assert.match(code, /^[A-HJ-NP-Z2-9]{5}$/);
  }
});

test("ballGroup maps 1..90 to nine groups", () => {
  assert.equal(ballGroup(1), 0);
  assert.equal(ballGroup(10), 0);
  assert.equal(ballGroup(11), 1);
  assert.equal(ballGroup(90), 8);
});

test("shuffle keeps every element and does not mutate the input", () => {
  const input = [1, 2, 3, 4, 5];
  const output = shuffle(input);
  assert.deepEqual([...output].sort((a, b) => a - b), input);
  assert.deepEqual(input, [1, 2, 3, 4, 5]);
});
