import { createTableExecutor, readList, type OptionValues, type Table, type TableGame } from '@perabel-hub/game-core';
import { callerOf, DECK, isPoint, JOKER, mightyOf, playable, rankOf, suitOf, winner, type Trick, type Trump } from './cards.js';

export const options = {
  rounds: { values: [3, 5, 10], default: 5 },
  minBid: { values: [12, 13, 14], default: 13 },
  misdeal: { values: [true, false], default: true },
} as const;

export interface Bid { trump: Trump; points: number }
export type Friend = { kind: 'card'; card: number } | { kind: 'first' } | { kind: 'none' };
export interface MightyView {
  round: number;
  rounds: number;
  minBid: number;
  bids: (Bid | 'pass' | null)[];
  best: (Bid & { seat: number }) | null;
  declarer: number | null;
  friend: Friend | null;
  /** Known once the friend card is played or the first trick is taken. */
  friendSeat: number | null;
  trick: Trick;
  taken?: number;
  counts: number[];
  /** Point cards taken by each seat; the declarer's side keeps them face down until the end. */
  points: number[][];
  history: { declarer: number; friend: number | null; bid: Bid; points: number; gains: number[] }[];
}
export interface MightyHand { cards: number[]; playable: number[]; kitty?: number[]; misdeal: boolean; isFriend: boolean }
interface Secret { kitty: number[]; buried: number[]; redeals: number }
type T = Table<MightyView, MightyHand, Secret, OptionValues<typeof options>>;
const LAST = 10, MAX = 20;

const sorted = (cards: number[]) => [...cards].sort((a, b) => suitOf(a) - suitOf(b) || rankOf(b) - rankOf(a));
const freshTrick = (number: number): Trick => ({ plays: [], suit: null, called: false, number });
/** Ten counts half and the joker takes one away; the spade ace is free. */
const strength = (cards: number[]) => cards.reduce((sum, id) =>
  sum + (id === JOKER ? -1 : id === mightyOf(-1) ? 0 : rankOf(id) === 10 ? 0.5 : isPoint(id) ? 1 : 0), 0);

function deal(t: T, first: number, again = false) {
  const v = t.view, pack = t.shuffle(DECK);
  if (!again) v.round++;
  t.state.hands = t.seats.map(i => {
    const cards = sorted(pack.slice(i * 10, i * 10 + 10));
    return { cards, playable: [], misdeal: !!t.options.misdeal && strength(cards) <= 1, isFriend: false };
  });
  t.state.secret = { kitty: pack.slice(50), buried: [], redeals: again ? (t.secret.redeals ?? 0) + 1 : 0 };
  Object.assign(v, {
    bids: t.seats.map(() => null), best: null, declarer: null, friend: null, friendSeat: null,
    trick: freshTrick(1), taken: undefined, counts: t.seats.map(() => 10), points: t.seats.map(() => []),
  });
  t.event('deal', { round: v.round, again });
  t.ask('bid', first);
}

/** A game without trump outranks the same number with one. */
const outranks = (bid: Bid, best: Bid | null) =>
  !best || bid.points > best.points || (bid.points === best.points && bid.trump === -1 && best.trump !== -1);

function readBid(t: T, value: Record<string, unknown>, floor = Number(t.options.minBid)): Bid {
  const { points, trump } = value;
  if (!Number.isInteger(points) || Number(points) < floor || Number(points) > MAX || ![-1, 0, 1, 2, 3].includes(trump as number))
    throw new Error('공약을 확인해 주세요.');
  return { points: points as number, trump: trump as Trump };
}

function nextBid(t: T, seat: number) {
  const v = t.view, open = t.seats.filter(i => v.bids[i] !== 'pass');
  if (!open.length) {
    t.event('allPass');
    return deal(t, (seat + 1) % 5, true);
  }
  if (v.best && (open.length === 1 || (v.best.points === MAX && v.best.trump === -1))) {
    const { seat: declarer } = v.best;
    v.declarer = declarer;
    const hand = t.hands[declarer];
    hand.kitty = t.secret.kitty;
    hand.cards = sorted([...hand.cards, ...t.secret.kitty]);
    v.counts[declarer] = 13;
    t.hands.forEach(h => { h.misdeal = false; });
    t.event('declare', { seat: declarer, points: v.best.points, trump: v.best.trump });
    return t.ask('prepare', declarer, t.state.turnSeconds && t.state.turnSeconds * 2);
  }
  for (let i = 1; i <= 5; i++) if (v.bids[(seat + i) % 5] !== 'pass') return t.ask('bid', (seat + i) % 5);
}

function turn(t: T, seat: number) {
  const v = t.view;
  t.hands.forEach((hand, i) => { hand.playable = i === seat ? playable(hand.cards, v.trick, v.best!.trump) : []; });
  t.ask('play', seat);
}

/** Winning pays for the bid itself and for every point above it. */
export function settle(bid: Bid, minBid: number, points: number, alone: boolean) {
  const won = points >= bid.points;
  let base = won ? (bid.points - minBid + 1) * 2 + points - bid.points : bid.points - points;
  if (bid.trump === -1) base *= 2;
  if (alone) base *= 2;
  // A clean sweep, or a declarer held to ten points or fewer.
  if (won ? points === MAX : points <= 10) base *= 2;
  return won ? base : -base;
}

function endRound(t: T) {
  const v = t.view, { declarer, best } = v;
  const friend = v.friendSeat;
  const side = [declarer!, ...(friend === null ? [] : [friend])];
  const points = side.reduce((sum, i) => sum + v.points[i].length, 0) + t.secret.buried.filter(isPoint).length;
  const value = settle(best!, v.minBid, points, friend === null);
  const gains = t.seats.map(i => i === declarer ? value * (friend === null ? 4 : 2) : i === friend ? value : -value);
  gains.forEach((gain, i) => { t.scores[i] += gain; });
  v.history.push({ declarer: declarer!, friend, bid: { trump: best!.trump, points: best!.points }, points, gains });
  t.event('round', { round: v.round, points });
  if (v.round >= v.rounds) t.finishByScore(`${v.rounds}판을 모두 마쳤어요.`);
  else t.ask('roundEnd', t.seats, 20);
}

export const mighty: TableGame<MightyView, MightyHand, Secret, typeof options> = {
  gameType: 'mighty',
  counts: [5],
  options,
  setup(t) {
    t.state.view = {
      round: 0, rounds: Number(t.options.rounds), minBid: Number(t.options.minBid), bids: [], best: null, declarer: null,
      friend: null, friendSeat: null, trick: freshTrick(1), counts: [], points: [], history: [],
    };
    deal(t, 0);
  },
  act(t, seat, action) {
    const v = t.view, hand = t.hands[seat];
    if (t.stage === 'roundEnd' && action.type === 'ready') {
      // The previous declarer opens the next auction.
      if (t.answered(seat)) deal(t, v.declarer!);
      return;
    }
    if (t.stage === 'bid') {
      if (action.type === 'misdeal') {
        if (!hand.misdeal || v.bids[seat]) throw new Error('딜미스를 선언할 수 없는 패예요.');
        t.event('misdeal', { seat, cards: hand.cards });
        return deal(t, seat, true);
      }
      if (action.type === 'pass') {
        v.bids[seat] = 'pass';
        t.event('pass', { seat });
      } else if (action.type === 'bid') {
        const bid = readBid(t, action);
        if (!outranks(bid, v.best)) throw new Error('이전 공약보다 높게 불러 주세요.');
        v.bids[seat] = bid;
        v.best = { ...bid, seat };
        t.event('bid', { seat, ...bid });
      } else throw new Error('잘못된 요청이에요.');
      return nextBid(t, seat);
    }
    if (t.stage === 'prepare' && action.type === 'prepare') {
      const buried = readList(action.bury, hand.cards, 3);
      const bid = readBid(t, action, v.best!.points);
      // Another trump costs two more points, so it is out of reach from 19.
      if (bid.trump !== v.best!.trump && bid.points < v.best!.points + 2)
        throw new Error('기루다를 바꾸려면 공약을 2 올려야 해요.');
      const friend = action.friend as Friend;
      if (friend?.kind === 'card') {
        if (!DECK.includes(friend.card)) throw new Error('프렌드 카드를 선택해 주세요.');
        v.friend = { kind: 'card', card: friend.card };
        // Naming a card the declarer holds or buried means playing alone, without telling anyone.
        const holder = t.seats.find(i => i !== seat && t.hands[i].cards.includes(friend.card));
        if (holder !== undefined) t.hands[holder].isFriend = true;
      } else if (friend?.kind === 'first' || friend?.kind === 'none') v.friend = { kind: friend.kind };
      else throw new Error('프렌드를 정해 주세요.');
      v.best = { ...bid, seat };
      v.bids[seat] = bid;
      t.secret.buried = buried;
      hand.cards = hand.cards.filter(id => !buried.includes(id));
      delete hand.kitty;
      v.counts[seat] = 10;
      t.event('prepare', { seat, ...bid, friend: v.friend });
      return turn(t, seat);
    }
    if (t.stage !== 'play' || action.type !== 'play') throw new Error('지금은 할 수 없는 동작이에요.');
    const id = action.card as number, { trick } = v, { trump } = v.best!;
    if (!playable(hand.cards, trick, trump).includes(id)) throw new Error('낼 수 없는 카드예요.');
    if (!trick.plays.length) {
      if (id === JOKER) {
        if (![0, 1, 2, 3].includes(action.suit as number)) throw new Error('조커로 부를 무늬를 선택해 주세요.');
        trick.suit = action.suit as number;
      } else trick.suit = suitOf(id);
      trick.called = id === callerOf(trump) && action.callJoker === true && trick.number !== 1;
    }
    hand.cards = hand.cards.filter(other => other !== id);
    hand.playable = [];
    v.counts[seat]--;
    trick.plays.push({ seat, card: id });
    t.event('play', { seat, card: id, called: trick.called && trick.plays.length === 1 });
    if (v.friend?.kind === 'card' && v.friend.card === id && seat !== v.declarer) {
      v.friendSeat = seat;
      t.event('friend', { seat });
    }
    if (trick.plays.length < 5) return turn(t, (seat + 1) % 5);
    v.taken = winner(trick, trump, LAST);
    v.points[v.taken].push(...trick.plays.map(play => play.card).filter(isPoint));
    if (trick.number === 1 && v.friend?.kind === 'first' && v.taken !== v.declarer) {
      v.friendSeat = v.taken;
      t.hands[v.taken].isFriend = true;
      t.event('friend', { seat: v.taken });
    }
    t.event('trick', { seat: v.taken });
    t.pause('taken', 1800);
  },
  resume(t) {
    const v = t.view, leader = v.taken!, { number } = v.trick;
    v.taken = undefined;
    v.trick = freshTrick(number + 1);
    if (number === LAST) endRound(t);
    else turn(t, leader);
  },
  auto(t, seat) {
    const v = t.view, { cards } = t.hands[seat];
    if (t.stage === 'roundEnd') return { type: 'ready' };
    if (t.stage === 'bid') {
      // When nobody at the table answers any more, somebody still has to play for the game to end.
      const last = !v.best && v.bids.filter(bid => bid === 'pass').length === 4;
      if (!last || t.secret.redeals < 2) return { type: 'pass' };
      const length = (suit: number) => cards.filter(id => suitOf(id) === suit).length;
      return { type: 'bid', points: v.minBid, trump: [0, 1, 2, 3].reduce((a, b) => length(b) > length(a) ? b : a) };
    }
    if (t.stage === 'prepare') {
      const { trump, points } = v.best!, mighty = mightyOf(trump);
      const cost = (id: number) => id === JOKER || id === mighty ? 100 : rankOf(id) + (suitOf(id) === trump ? 50 : 0);
      const bury = [...cards].sort((a, b) => cost(a) - cost(b)).slice(0, 3);
      const friend = [mighty, JOKER].find(id => !cards.includes(id));
      return { type: 'prepare', bury, trump, points, friend: friend === undefined ? { kind: 'first' } : { kind: 'card', card: friend } };
    }
    const legal = playable(cards, v.trick, v.best!.trump);
    const id = legal.reduce((a, b) => (rankOf(b) || 99) < (rankOf(a) || 99) ? b : a);
    return { type: 'play', card: id, suit: 0 };
  },
};
export const execute = createTableExecutor(mighty);
