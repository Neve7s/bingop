/* Bingo game logic. Pure functions so they can be unit-tested in Node. */

export const MIN_BALL = 1;
export const MAX_BALL = 90;
export const CARD_SIZE = 10;
export const TOTAL_BALLS = MAX_BALL - MIN_BALL + 1;

/** Unambiguous alphabet: no I, O, 0 or 1. */
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Fisher-Yates shuffle. Returns a new array, never mutates the input. */
export function shuffle(list, rng = Math.random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** A short human-friendly room code, e.g. "K7Q2M". */
export function randomCode(length = 5, rng = Math.random) {
  let code = "";
  for (let i = 0; i < length; i += 1) {
    code += CODE_ALPHABET[Math.floor(rng() * CODE_ALPHABET.length)];
  }
  return code;
}

/** All 90 balls in random draw order. The last item is drawn first. */
export function makePool(rng = Math.random) {
  const balls = [];
  for (let n = MIN_BALL; n <= MAX_BALL; n += 1) balls.push(n);
  return shuffle(balls, rng);
}

/** One card: 10 distinct numbers, ascending. */
export function makeCard(rng = Math.random) {
  const picks = new Set();
  while (picks.size < CARD_SIZE) {
    picks.add(MIN_BALL + Math.floor(rng() * TOTAL_BALLS));
  }
  return [...picks].sort((a, b) => a - b);
}

export function makeCards(count, rng = Math.random) {
  return Array.from({ length: Math.max(0, count) }, () => makeCard(rng));
}

/** True when every number on the card has already been drawn. */
export function cardComplete(card, drawnSet) {
  return card.length > 0 && card.every((n) => drawnSet.has(n));
}

/**
 * First completed card among the players.
 * Returns { playerId, cardIndex } or null.
 */
export function findWinner(players, drawn) {
  const drawnSet = new Set(drawn);
  for (const player of players) {
    const cards = player?.cards ?? [];
    for (let i = 0; i < cards.length; i += 1) {
      if (cardComplete(cards[i], drawnSet)) {
        return { playerId: player.id, cardIndex: i };
      }
    }
  }
  return null;
}

/** 0..8 color group for a ball number (1-10 -> 0, 11-20 -> 1, …). */
export function ballGroup(n) {
  return Math.min(8, Math.floor((n - MIN_BALL) / 10));
}
