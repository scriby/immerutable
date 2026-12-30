import {ISortedIndexNode, SortedIndex} from './sortedindex';
import {snapshotOrder} from './sortedmap';
import {produce} from 'immer';

type Entry = [number, number];   // [order, key]

const compareEntries = (a: Entry, b: Entry) => a[0] - b[0] || a[1] - b[1];

function entries(index: SortedIndex<number>, root: ISortedIndexNode): Entry[] {
  const keys = Array.from(index.iterate(root, false, key => key as number));
  const orders: number[] = [];
  collectOrders(root, orders);
  return keys.map((key, i) => [orders[i], key] as Entry);
}

function collectOrders(node: ISortedIndexNode, out: number[]): void {
  if (node.c === undefined) out.push(...node.o);
  else node.c.forEach(child => collectOrders(child, out));
}

/**
 * Checks node widths, uniform depth, frozen nodes, that separators bound their
 * subtrees, and that each separator is the first entry of the child after it
 * (so no removed order lingers as a separator).
 */
function checkInvariants(root: ISortedIndexNode, max: number): void {
  const leafDepths = new Set<number>();
  const visit = (node: ISortedIndexNode, depth: number, low?: Entry, high?: Entry) => {
    expect(Object.isFrozen(node)).toBe(true);
    expect(node.o.length).toBe(node.k.length);
    if (node.c === undefined) {
      leafDepths.add(depth);
      expect(node.o.length).toBeLessThanOrEqual(max);
      // Only the root may be empty: an empty leaf would hide the edge entries.
      if (node !== root) expect(node.o.length).toBeGreaterThan(0);
      for (let i = 0; i < node.o.length; i++) {
        const entry: Entry = [node.o[i], node.k[i] as number];
        if (i > 0) expect(compareEntries([node.o[i - 1], node.k[i - 1] as number], entry)).toBeLessThan(0);
        if (low) expect(compareEntries(low, entry)).toBeLessThanOrEqual(0);
        if (high) expect(compareEntries(entry, high)).toBeLessThan(0);
      }
      return;
    }
    expect(node.c.length).toBe(node.o.length + 1);
    expect(node.c.length).toBeLessThanOrEqual(max);
    expect(node.c.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < node.c.length; i++) {
      let first = node.c[i];
      while (first.c !== undefined) first = first.c[0];
      expect(first.k[0]).toBe(node.k[i - 1]);
      expect(first.o[0]).toBe(node.o[i - 1]);
    }
    node.c.forEach((child, i) => visit(child, depth + 1,
      i === 0 ? low : [node.o[i - 1], node.k[i - 1] as number],
      i === node.o.length ? high : [node.o[i], node.k[i] as number]));
  };
  visit(root, 0);
  expect(leafDepths.size).toBeLessThanOrEqual(1);
}

/** Checks that each separator is a copy of the first entry of the child after it, whatever the key order. */
function checkSeparators(node: ISortedIndexNode): void {
  if (node.c === undefined) return;
  for (let i = 1; i < node.c.length; i++) {
    let first = node.c[i];
    while (first.c !== undefined) first = first.c[0];
    expect([node.o[i - 1], node.k[i - 1]]).toEqual([first.o[0], first.k[0]]);
  }
  node.c.forEach(checkSeparators);
}

describe('Sorted index', () => {
  it.each([4, 6, 64])('matches a sorted-array model through inserts, moves and removals (max %s)', max => {
    const index = new SortedIndex<number>((a, b) => a - b, max);
    let root = index.empty();
    let model: Entry[] = [];
    let seed = max;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const snapshots: Array<[ISortedIndexNode, Entry[]]> = [];

    for (let step = 0; step < 3000; step++) {
      const key = random(400);
      const existing = model.find(entry => entry[1] === key);
      // Mostly ascending orders exercise the append-aware splits; the rest are random.
      const order = step % 3 === 0 ? step : random(50);
      const operation = random(3);
      if (existing === undefined) {
        root = index.insert(root, order, key);
        model.push([order, key]);
      } else if (operation === 0) {
        root = index.remove(root, existing[0], key)!;
        model = model.filter(entry => entry[1] !== key);
      } else {
        root = index.move(root, existing[0], order, key)!;
        existing[0] = order;
      }
      model.sort(compareEntries);

      expect(index.edgeKey(root, false)).toBe(model.length ? model[0][1] : undefined);
      expect(index.edgeKey(root, true)).toBe(model.length ? model[model.length - 1][1] : undefined);
      if (step % 97 === 0) {
        checkInvariants(root, max);
        snapshots.push([root, model.map(entry => [...entry] as Entry)]);
      }
    }

    checkInvariants(root, max);
    expect(entries(index, root)).toEqual(model);
    expect(Array.from(index.iterate(root, true, key => key))).toEqual(model.map(entry => entry[1]).reverse());
    // Earlier versions are untouched by later changes.
    for (const [snapshot, expected] of snapshots) expect(entries(index, snapshot)).toEqual(expected);
  });

  it('never leaves an empty leaf after an append split and removals', () => {
    // An interior split on append once gave the right half a single child,
    // which removals could empty, hiding the last entry.
    const index = new SortedIndex<number>((a, b) => a - b, 4);
    let root = index.empty();
    const model = new Set<number>();
    const set = (key: number) => { if (!model.has(key)) { root = index.insert(root, key, key); model.add(key); } };
    const remove = (key: number) => { root = index.remove(root, key, key)!; model.delete(key); };
    [27, 28, 9, 20, 18, 11].forEach(set);
    remove(28);
    [23, 16, 21, 19, 3, 29].forEach(set);
    remove(18);
    remove(29);
    checkInvariants(root, 4);
    expect(index.edgeKey(root, true)).toBe(Math.max(...model));
    expect(index.edgeKey(root, false)).toBe(Math.min(...model));
  });

  it('never leaves a lone child when a removal joins two interior nodes', () => {
    // Evening out the children of the joined nodes as well could merge them all into one.
    const index = new SortedIndex<number>((a, b) => a - b, 4);
    let root = index.empty();
    const model = new Set<number>();
    // Each key is inserted, or removed if it is present.
    for (const key of [28, 24, 26, 7, 42, 41, 39, 14, 3, 33, 14, 27, 10, 23, 34, 41, 37, 9, 36, 35, 42]) {
      root = model.has(key) ? index.remove(root, key, key)! : index.insert(root, key, key);
      if (!model.delete(key)) model.add(key);
      checkInvariants(root, 4);
    }
    expect(Array.from(index.iterate(root, false))).toEqual(Array.from(model).sort((a, b) => a - b));
  });

  it('keeps both edges correct through long random churn at the production size', () => {
    const index = new SortedIndex<number>((a, b) => a - b, 32);
    let root = index.empty();
    const model = new Set<number>();
    let seed = 11;
    const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let step = 0; step < 20000; step++) {
      const key = random(1500);
      if (model.has(key)) { root = index.remove(root, key, key)!; model.delete(key); }
      else { root = index.insert(root, key, key); model.add(key); }
      if (step % 50 === 0) {
        expect(index.edgeKey(root, true)).toBe(model.size ? Math.max(...model) : undefined);
        expect(index.edgeKey(root, false)).toBe(model.size ? Math.min(...model) : undefined);
      }
    }
    checkInvariants(root, 32);
  });

  it('rejects node sizes too small to rebalance', () => {
    expect(() => new SortedIndex<number>((a, b) => a - b, 3)).toThrow();
    expect(() => new SortedIndex<number>((a, b) => a - b, 4)).not.toThrow();
  });

  it('drains to an empty tree and reports missing entries', () => {
    const index = new SortedIndex<number>((a, b) => a - b, 4);
    let root = index.empty();
    for (let i = 0; i < 200; i++) root = index.insert(root, i % 7, i);
    expect(index.remove(root, 3, 4)).toBeUndefined();
    expect(index.move(root, 3, 5, 4)).toBeUndefined();
    expect(index.contains(root, 4, 4)).toBe(true);
    for (let i = 0; i < 200; i++) {
      root = index.remove(root, i % 7, i)!;
      checkInvariants(root, 4);
    }
    expect(Array.from(index.iterate(root, false, key => key))).toEqual([]);
    expect(index.edgeKey(root, false)).toBeUndefined();
  });

  it('reads and replaces stored orders in an index sorted by key alone', () => {
    // The LRU cache keeps each key's position in the recency order this way.
    const index = new SortedIndex<number>(() => 0, 4);
    let root = index.empty();
    const model = new Map<number, number>();
    let seed = 7;
    const random = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 8) % n;
    };

    for (let step = 0; step < 4000; step++) {
      const key = random(300);
      if (!model.has(key)) {
        expect(index.storedOrder(root, 0, key)).toBeUndefined();
        expect(index.replaceOrder(root, 0, key, step)).toBeUndefined();
        root = index.insert(root, step, key);
        model.set(key, step);
      } else if (random(4) === 0) {
        root = index.remove(root, 0, key)!;
        model.delete(key);
      } else {
        const before = root;
        const replaced = index.replaceOrder(root, 0, key, step)!;
        expect(replaced.previous).toBe(model.get(key));
        // The earlier version is untouched.
        expect(index.storedOrder(before, 0, key)).toBe(model.get(key));
        root = replaced.index;
        model.set(key, step);
      }
      expect(index.storedOrder(root, 0, key)).toBe(model.get(key));
      if (step % 53 === 0) {
        const expected = Array.from(model).sort((a, b) => a[0] - b[0]).map(([key, order]) => [order, key]);
        expect(entries(index, root)).toEqual(expected);
        checkSeparators(root);
      }
    }

    // Replace every order, so those of the keys that are separators as well.
    expect(root.c).toBeDefined();
    for (const key of Array.from(model.keys())) {
      root = index.replaceOrder(root, 0, key, -key)!.index;
      model.set(key, -key);
    }
    checkSeparators(root);
    expect(entries(index, root)).toEqual(Array.from(model).sort((a, b) => a[0] - b[0]).map(([key, order]) => [order, key]));
  });

  it('reads a restored undefined order as undefined when it looks one up or replaces it', () => {
    const index = new SortedIndex<number | undefined>(() => 0, 4);
    const root: ISortedIndexNode = JSON.parse(JSON.stringify(index.insert(index.empty(), undefined, 1)));
    expect(root.o).toEqual([null]);

    expect(index.storedOrder(root, 0, 1)).toBeUndefined();
    const replaced = index.replaceOrder(root, 0, 1, 5)!;
    expect(replaced.previous).toBeUndefined();
    expect(index.storedOrder(replaced.index, 0, 1)).toBe(5);
  });

  it('orders keys by the comparer it is given, at every level', () => {
    // Descending, so that any comparison made with the default order shows.
    const descending = (a: number | string, b: number | string) => (b as number) - (a as number);
    const index = new SortedIndex<number>(() => 0, 4, descending);
    let root = index.empty();
    const keys = Array.from({length: 120}, (_, i) => (i * 37) % 120);
    for (const key of keys) root = index.insert(root, key, key);
    const listed = () => Array.from(index.iterate(root, false, key => key as number));
    expect(root.c).toBeDefined();
    expect(listed()).toEqual(Array.from({length: 120}, (_, i) => 119 - i));

    for (const key of keys) {
      expect(index.contains(root, 0, key)).toBe(true);
      expect(index.storedOrder(root, 0, key)).toBe(key);
      const replaced = index.replaceOrder(root, 0, key, key + 1000)!;
      expect(replaced.previous).toBe(key);
      root = replaced.index;
    }
    expect(entries(index, root)).toEqual(Array.from({length: 120}, (_, i) => [1119 - i, 119 - i]));

    for (const key of keys.filter(key => key % 3 !== 0)) root = index.remove(root, 0, key)!;
    expect(listed()).toEqual(Array.from({length: 40}, (_, i) => 117 - 3 * i));
    expect(index.remove(root, 0, 1)).toBeUndefined();
    checkSeparators(root);
  });

  it('lists the first entries in order, reading a restored undefined order as undefined', () => {
    const index = new SortedIndex<number | undefined>((a, b) => (a === undefined ? Infinity : a) - (b === undefined ? Infinity : b), 4);
    let root = index.empty();
    for (let key = 0; key < 50; key++) root = index.insert(root, (key * 7) % 50, key);

    expect(index.firstEntries(root, 0)).toEqual({orders: [], keys: []});
    expect(index.firstEntries(root, 12)).toEqual({
      orders: Array.from({length: 12}, (_, order) => order),
      keys: Array.from({length: 12}, (_, order) => (order * 43) % 50), // 43 is the inverse of 7 modulo 50
    });
    expect(index.firstEntries(root, 80).keys.length).toBe(50);

    let small = index.insert(index.insert(index.empty(), undefined, 1), 5, 2);
    small = JSON.parse(JSON.stringify(small));
    expect(index.firstEntries(small, 2)).toEqual({orders: [5, undefined], keys: [2, 1]});
  });

  it('snapshots structured ordering keys so later mutation cannot reach the index', () => {
    const order = {rank: [1, 2], at: new Date(5)};
    const snapshot = snapshotOrder(order);
    order.rank.push(3);
    order.at.setTime(9);
    expect(snapshot).toEqual({rank: [1, 2], at: new Date(5)});
    expect(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.rank)).toBe(true);
    expect(snapshotOrder(7)).toBe(7);
    const rank = Symbol('rank');
    const withSymbol = snapshotOrder({[rank]: [3], name: 'x'});
    expect((withSymbol as any)[rank]).toEqual([3]);
    expect(Object.isFrozen((withSymbol as any)[rank])).toBe(true);
  });

  it('locates an entry with its immediate neighbours across leaf boundaries', () => {
    const index = new SortedIndex<number>((a, b) => a - b, 4);
    let root = index.empty();
    for (let i = 0; i < 30; i++) root = index.insert(root, i * 10, i);

    expect(index.locate(root, 5, 0)).toBeUndefined();
    for (let i = 0; i < 30; i++) {
      expect(index.locate(root, i * 10, i)).toEqual({
        stored: i * 10,
        before: i === 0 ? undefined : {order: (i - 1) * 10, key: i - 1},
        after: i === 29 ? undefined : {order: (i + 1) * 10, key: i + 1},
      });
    }
  });

  it('drops the first count entries while maintaining equal depth, occupancy and separators', () => {
    const index = new SortedIndex<number>((a, b) => a - b, 4);
    let full = index.empty();
    for (let i = 0; i < 100; i++) full = index.insert(full, i, i);
    for (const count of [0, 1, 2, 3, 4, 5, 15, 31, 32, 33, 63, 64, 98, 99, 100, 150]) {
      const dropped = index.dropFirst(full, count);
      const expected = count >= 100 ? [] : Array.from({length: 100 - count}, (_, i) => i + count);
      expect(Array.from(index.iterate(dropped, false))).toEqual(expected);
      checkInvariants(dropped, 4);
    }
  });

  it('removes batches of keys in one pass while maintaining tree invariants', () => {
    const index = new SortedIndex<number>(undefined, 4);
    let root = index.empty();
    for (let i = 0; i < 120; i++) root = index.insert(root, i, i);

    const batches = [
      Array.from({length: 30}, (_, i) => i), // contiguous prefix
      Array.from({length: 30}, (_, i) => 90 + i), // contiguous suffix
      Array.from({length: 30}, (_, i) => 30 + i * 2), // interleaved middle + duplicates/misses
    ];
    const remaining = new Set(Array.from({length: 120}, (_, i) => i));
    for (const batch of batches) {
      root = index.removeKeys(root, [...batch, 999, batch[0]]);
      for (const key of batch) remaining.delete(key);
      expect(Array.from(index.iterate(root, false))).toEqual(Array.from(remaining).sort((a, b) => a - b));
      checkInvariants(root, 4);
    }
    root = index.removeKeys(root, Array.from(remaining));
    expect(Array.from(index.iterate(root, false))).toEqual([]);
    checkInvariants(root, 4);
  });

  it('removes exact multiplicity for duplicate restored null keys in removeKeys', () => {
    const keyClass = (k: any) => k === null ? 0 : k !== k ? 1 : k === -Infinity ? 2 : k === Infinity ? 3 : 4;
    const compare = (a: any, b: any) => (keyClass(a) - keyClass(b)) || (a === b ? 0 : a < b ? -1 : 1);
    const index = new SortedIndex<number>(undefined, 4, compare);
    // Simulate a JSON-restored uses index containing two null keys (from NaN and Infinity).
    let root = index.empty();
    root = index.insert(root, 0, NaN);
    root = index.insert(root, 1, Infinity);
    for (let i = 0; i < 10; i++) root = index.insert(root, i + 2, i);
    root = JSON.parse(JSON.stringify(root));

    const afterOne = index.removeKeys(root, [null as any, 0]);
    expect(Array.from(index.iterate(afterOne, false))).toEqual([null, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const afterTwo = index.removeKeys(root, [null as any, null as any, 0]);
    expect(Array.from(index.iterate(afterTwo, false))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);

    // Prepending NaN splits the leaf so NaN and Infinity straddle the separator.
    let split = index.empty();
    for (const k of [Infinity, 1, 2, 3, NaN]) split = index.insert(split, 0, k);
    split = JSON.parse(JSON.stringify(split));
    expect(Array.from(index.iterate(index.removeKeys(split, [null as any, null as any]), false))).toEqual([1, 2, 3]);
    expect(Array.from(index.iterate(index.removeKeys(split, [null as any]), false))).toEqual([null, 1, 2, 3]);
  });

  it('keeps invariants after dropFirst on non-uniform trees built with mixed inserts and removes', () => {
    const index = new SortedIndex<number>((a, b) => a - b, 4);
    let root = index.empty();
    const present: number[] = [];
    for (let i = 0; i < 200; i++) {
      const k = (i * 37) % 200;
      root = index.insert(root, k, k);
      present.push(k);
    }
    for (let i = 0; i < 200; i += 3) {
      root = index.remove(root, i, i)!;
    }
    const sorted = present.filter(k => k % 3 !== 0).sort((a, b) => a - b);
    for (let count = 0; count <= sorted.length; count += 7) {
      const dropped = index.dropFirst(root, count);
      expect(Array.from(index.iterate(dropped, false))).toEqual(sorted.slice(count));
      checkInvariants(dropped, 4);
    }
  });

  it('copies frozen Dates so setTime cannot mutate a stored ordering key', () => {
    const frozenDate = Object.freeze(new Date(1000));
    const snapshot = snapshotOrder(frozenDate);
    expect(snapshot).not.toBe(frozenDate);
    frozenDate.setTime(9999);
    expect(snapshot.getTime()).toBe(1000);
  });

  it('stores frozen ordering keys and unchanged drafts without copying them', () => {
    const frozen = Object.freeze({rank: Object.freeze([1, 2])});
    expect(snapshotOrder(frozen)).toBe(frozen);
    const state = produce({order: {rank: 1, items: [1, 2, 3]}}, () => undefined);
    produce(state, draft => {
      expect(snapshotOrder(draft.order)).toBe(state.order);
      draft.order.rank = 2;
      const changed = snapshotOrder(draft.order);
      expect(changed).toEqual({rank: 2, items: [1, 2, 3]});
      expect(changed.items).toBe(state.order.items);
    });
  });
});
