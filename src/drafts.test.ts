import {current, enablePatches, isDraft, produce, produceWithPatches, applyPatches, setAutoFreeze} from 'immer';
import {LruCacheAdapter} from './lrucache';
import {MapAdapter} from './map';
import {SortedMapAdapter} from './sortedmap';
import {untouched, untouchedRoot} from './util';

enablePatches();

type Item = {order: number, tag?: number};
type Key = number|string;

// Keys whose hashes share 0, 6 or all 7 levels, and twins that share a bucket name.
const KEYS: Key[] = [
  ...Array.from({length: 12}, (_, i) => i), ...Array.from({length: 5}, (_, i) => 1 + (i + 1) * 2 ** 28),
  1 + 2 ** 24, 1 + 2 ** 20, 'Aa', 'BB', 'AaAa', 'BBBB', 'AaBB', 'BBAa', 1.5, '1.5', NaN, '__proto__', 'constructor',
];

describe.each([true, false])('several calls per producer against a model (auto-freeze: %s)', autoFreeze => {
  beforeAll(() => setAutoFreeze(autoFreeze));
  afterAll(() => setAutoFreeze(true));

  const map = new MapAdapter<Key, Item>();
  const sorted = new SortedMapAdapter<Key, Item, number>({getOrderingKey: item => item.order, maxItemsPerLevel: 4});
  const lru = new LruCacheAdapter<Key, Item>(1000);

  it.each([
    ['map', map], ['sorted map', sorted], ['LRU cache', lru],
  ] as Array<[string, any]>)('%s', (_name, adapter) => {
    let seed = 0x5eed;
    const random = (limit: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return (seed >>> 8) % limit;
    };
    let state: any = {c: adapter.create()};
    let model = new Map<Key, Item>();
    const contents = (c: any) => new Map(Array.from(adapter.getIterable(c) as Iterable<[Key, Item]>).map(([k, v]) => [k, {...v}] as [Key, Item]));

    const step = (draft: any) => {
      const key = KEYS[random(KEYS.length)], order = random(50);
      switch (random(8)) {
        case 0: case 1: adapter.set(draft.c, key, {order}); model.set(key, {order}); break;
        case 2: adapter.remove(draft.c, key); model.delete(key); break;
        case 3: {
          const result = adapter.update(draft.c, key, (item: Item) => { item.order = order; });
          expect(result === undefined).toBe(!model.has(key));
          if (model.has(key)) model.set(key, {...model.get(key)!, order});
          break;
        }
        case 4: {
          // What get hands out must be tracked, whatever happened to its neighbours.
          const item = adapter.get(draft.c, key);
          expect(item === undefined ? undefined : {...item}).toEqual(model.get(key));
          if (item !== undefined) { item.tag = order; model.set(key, {...model.get(key)!, tag: order}); }
          break;
        }
        case 5: expect(adapter.has(draft.c, key)).toBe(model.has(key)); break;
        case 6: {
          // Store the value already there.
          const item = adapter.get(draft.c, key);
          if (item !== undefined) adapter.set(draft.c, key, item);
          break;
        }
        default: expect(new Set(adapter.getKeysIterable(draft.c))).toEqual(new Set(model.keys()));
      }
      expect(adapter.getSize(draft.c)).toBe(model.size);
    };

    for (let round = 0; round < 1500; round++) {
      const before = contents(state.c);
      const previous = state;
      const mode = random(4);
      const [next, patches, inverse] = produceWithPatches(state as {c: any}, draft => {
        // Sometimes the collection is a plain object created in this producer.
        if (random(60) === 0) { draft.c = adapter.create(); model = new Map(); }
        for (let i = random(8); i >= 0; i--) step(draft);
        if (mode === 0) {
          const inner = produce(draft as {c: any}, nested => { for (let i = random(4); i >= 0; i--) step(nested); });
          draft.c = inner.c;
        }
        for (let i = random(4); i >= 0; i--) step(draft);
        if (mode === 1) expect(contents((current(draft) as any).c)).toEqual(model);
      });
      state = next;
      expect(contents(state.c)).toEqual(model);
      expect(contents(previous.c)).toEqual(before);
      expect(contents((applyPatches(previous, patches) as any).c)).toEqual(model);
      expect(contents((applyPatches(next, inverse) as any).c)).toEqual(before);
      // JSON cannot represent a NaN key.
      if (round % 100 === 99 && !model.has(NaN)) state = JSON.parse(JSON.stringify(state));
    }
  });
});

describe('fewer drafts', () => {
  const adapter = new MapAdapter<number, any>();
  const filled = (value: (i: number) => any) => produce(adapter.create(), draft => { for (let i = 0; i < 200; i++) adapter.set(draft, i, value(i)); });

  it('removes and replaces entries, leaving the earlier state alone', () => {
    const map = filled(i => ({n: i}));
    const next = produce(map, draft => {
      adapter.remove(draft, 8);
      adapter.remove(draft, 24);
      adapter.set(draft, 7, {n: -7});
      adapter.set(draft, 7, {n: -8});
    });
    expect([7, 8, 24].map(key => adapter.get(next, key))).toEqual([{n: -8}, undefined, undefined]);
    expect([7, 8, 24].map(key => adapter.get(map, key))).toEqual([{n: 7}, {n: 8}, {n: 24}]);
    expect(adapter.getSize(next)).toBe(198);
  });

  it('keeps the state when nothing changes', () => {
    const map = filled(i => i % 2 ? undefined : {n: i});
    expect(produce(map, draft => {
      adapter.set(draft, 1, undefined);
      adapter.set(draft, 2, adapter.get(map, 2));
      adapter.remove(draft, 1000);
      adapter.remove(draft, 7 + 2 ** 24);
    })).toBe(map);
  });

  it('drafts nothing to remove an absent key', () => {
    const map = filled(i => ({n: i}));
    produce(map, draft => {
      adapter.remove(draft, 1000);
      expect(untouched(draft, 'root')).toBe(map.root);
    });
  });

  it('sees every change once a root was touched, in this producer and the next', () => {
    let map = filled(i => ({n: i}));
    for (let round = 0; round < 3; round++) {
      map = produce(map, draft => {
        expect(untouchedRoot(draft)).toBe(map.root);
        adapter.set(draft, 500 + round, {n: 0});
        expect(untouchedRoot(draft)).toBeUndefined();
        expect(untouchedRoot(draft)).toBeUndefined();
        expect([adapter.has(draft, 500 + round), adapter.has(draft, round)]).toEqual([true, true]);
        adapter.remove(draft, round);
        expect(adapter.has(draft, round)).toBe(false);
      });
    }
    expect(adapter.getSize(map)).toBe(200);
  });

  it('lets an update updater set its own key, whose result still wins', () => {
    const map = filled(i => ({n: i}));
    const next = produce(map, draft => {
      adapter.update(draft, 3, () => { adapter.set(draft, 3, {n: 'inner'}); return {n: 'outer'}; });
    });
    expect(adapter.get(next, 3)).toEqual({n: 'outer'});
  });

  it('leaves an LRU cache as it is when the entry used last is used again', () => {
    const lru = new LruCacheAdapter<number, any>(10);
    const cache = produce(lru.create(), draft => { for (let i = 0; i < 5; i++) lru.set(draft, i, {n: i}); });
    expect(produce(cache, draft => { lru.get(draft, 4); })).toBe(cache);
    const next = produce(cache, draft => { lru.set(draft, 4, {n: 40}); lru.update(draft, 4, item => { item.n++; }); lru.get(draft, 0); });
    expect(Array.from(lru.getIterable(next))).toEqual([[1, {n: 1}], [2, {n: 2}], [3, {n: 3}], [4, {n: 41}], [0, {n: 0}]]);
  });
});
