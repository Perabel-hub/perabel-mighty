import assert from 'node:assert/strict';
import test from 'node:test';
import { mighty, settle } from '../dist/mighty/mighty.js';
import { callerOf, card, DECK, isPoint, JOKER, mightyOf, playable, winner } from '../dist/mighty/cards.js';
import { contract, playOut, table } from './table.mjs';

const choose = (t, seat) => {
  const v = t.view, hand = t.hands[seat];
  if (t.state.stage === 'bid' && t.random(3) === 0) {
    const points = v.best ? v.best.points + 1 : v.minBid;
    if (points <= 20) return { type: 'bid', points, trump: t.random(5) - 1 };
  }
  if (t.state.stage === 'prepare') return { ...t.auto(seat), friend: [{ kind: 'first' }, { kind: 'none' }, { kind: 'card', card: t.random(53) }][t.random(3)] };
  if (t.state.stage === 'play') return { type: 'play', card: hand.playable[t.random(hand.playable.length)], suit: t.random(4), callJoker: !!t.random(2) };
};
contract(test, mighty, choose);
const S = 0, D = 1, H = 2, C = 3;
const trick = (cards, extra = {}) => ({ plays: cards.map((id, seat) => ({ seat, card: id })), suit: null, called: false, number: 5, ...extra });

test('names the mighty and the joker caller for each trump', () => {
  assert.equal(mightyOf(H), card(S, 14));
  assert.equal(mightyOf(S), card(D, 14));
  assert.equal(callerOf(H), card(C, 3));
  assert.equal(callerOf(C), card(S, 3));
  assert.equal(DECK.filter(isPoint).length, 20);
});
test('ranks mighty, joker, trump and the led suit', () => {
  const run = (cards, extra) => winner(trick(cards, { suit: H, ...extra }), C, 10);
  assert.equal(run([card(H, 14), JOKER, card(S, 14), card(C, 14), card(H, 2)]), 2);
  assert.equal(run([card(H, 14), JOKER, card(C, 14), card(H, 3), card(H, 2)]), 1);
  assert.equal(run([card(H, 14), card(C, 2), card(D, 14), card(H, 3), card(H, 2)]), 1);
  assert.equal(run([card(H, 9), JOKER, card(D, 14), card(H, 3), card(H, 2)], { number: 1 }), 0);
  assert.equal(run([card(H, 9), JOKER, card(D, 14), card(H, 3), card(H, 2)], { number: 10 }), 0);
  assert.equal(run([card(H, 9), JOKER, card(D, 14), card(H, 3), card(H, 2)], { called: true }), 0);
});
test('follows suit, with the mighty and the joker always free', () => {
  const hand = [card(H, 5), card(D, 6), card(S, 14), JOKER];
  assert.deepEqual(playable(hand, trick([card(H, 9)], { suit: H }), C), [card(H, 5), card(S, 14), JOKER]);
  assert.deepEqual(playable(hand, trick([card(C, 3)], { suit: C, called: true }), H), [card(S, 14), JOKER]);
  assert.deepEqual(playable([card(H, 5), card(C, 5)], trick([], { number: 1 }), H), [card(C, 5)]);
  assert.deepEqual(playable([card(H, 5)], trick([], { number: 1 }), H), [card(H, 5)]);
});
test('settles won and lost games so that every round sums to zero', () => {
  assert.equal(settle({ points: 13, trump: H }, 13, 13, false), 2);
  assert.equal(settle({ points: 14, trump: H }, 13, 16, false), 6);
  assert.equal(settle({ points: 14, trump: -1 }, 13, 16, false), 12);
  assert.equal(settle({ points: 13, trump: H }, 13, 20, true), 36);
  assert.equal(settle({ points: 14, trump: H }, 13, 12, false), -2);
  assert.equal(settle({ points: 14, trump: H }, 13, 10, false), -8);
  let friends = 0;
  for (let seed = 30; seed < 36; seed++) {
    const t = playOut(table(mighty, { seed }), choose);
    assert.equal(t.state.scores.reduce((a, b) => a + b), 0);
    for (const round of t.view.history) { assert.ok(round.points >= 0 && round.points <= 20); friends += Number(round.friend !== null); }
  }
  assert.ok(friends > 3);
});
test('the auction needs a higher bid and redeals when everybody passes', () => {
  const t = table(mighty, { options: { misdeal: false } }).start().send(0, { type: 'bid', points: 13, trump: H });
  assert.throws(() => t.send(1, { type: 'bid', points: 13, trump: S }));
  t.send(1, { type: 'bid', points: 13, trump: -1 });
  for (const seat of [2, 3, 4, 0]) t.send(seat, { type: 'pass' });
  assert.equal(t.view.declarer, 1);
  assert.equal(t.hands[1].cards.length, 13);
  const bury = t.hands[1].cards.slice(0, 3);
  assert.throws(() => t.send(1, { type: 'prepare', bury, points: 14, trump: S, friend: { kind: 'none' } }));
  t.send(1, { type: 'prepare', bury, points: 15, trump: S, friend: { kind: 'none' } });
  assert.deepEqual([t.state.stage, t.view.counts[1]], ['play', 10]);
  const passed = table(mighty).start();
  for (let i = 0; i < 5; i++) passed.send(i, { type: 'pass' });
  assert.deepEqual([passed.view.round, passed.state.stage, passed.view.best], [1, 'bid', null]);
});

test('trump cannot change when the promise cannot rise by two', () => {
  for (const points of [18, 19, 20]) {
    const t = table(mighty, { options: { misdeal: false } }).start().send(0, { type: 'bid', points, trump: H });
    for (const seat of [1, 2, 3, 4]) t.send(seat, { type: 'pass' });
    const prepare = trump => t.send(0, { type: 'prepare', bury: t.hands[0].cards.slice(0, 3), points: 20, trump, friend: { kind: 'none' } });
    if (points > 18) assert.throws(() => prepare(S));
    prepare(points > 18 ? H : S);
    assert.equal(t.state.stage, 'play');
  }
});
