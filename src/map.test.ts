import produce, {mutate} from './test-support/immer';
import * as hash from './hash';
import {IMap, Key, MapAdapter} from './map';
import {isDraft, untouched} from './util';

describe('map', () => {
  const range = (start: number, end: number) => new Array(end - start + 1).join().split(',').map((empty, i) => i + start);

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('creates a map', () => {
    const adapter = new MapAdapter();
    const map = adapter.create();

    expect(map.root || undefined).not.toBeUndefined();
    expect(map.size).toBe(0);
  });

  it('gets undefined for a non-existent map key', () => {
    const adapter = new MapAdapter();
    const map = adapter.create();

    const value = adapter.get(map, 'test');

    expect(value).toBeUndefined();
  });

  it('sets a map value', () => {
    const adapter = new MapAdapter();
    const map = adapter.create();
    const testValue = { testKey: 'test value' };

    adapter.set(map, 'test', testValue);

    const fromMap = adapter.get(map, 'test');
    expect(fromMap).toBe(testValue);
    expect(map.size).toBe(1);
  });

  it('correctly handles different keys with the same hash code', () => {
    const adapter = new MapAdapter();
    const map = adapter.create();
    jest.spyOn(hash, 'hash').mockImplementation(() => {
      return 987654321;
    });

    const testValue1 = { testKey: 'test value' };
    const testValue2 = { testKey: 'test value 2' };

    adapter.set(map, 0, testValue1);
    adapter.set(map, 1, testValue2);

    const fromMap1 = adapter.get(map, 0);
    expect(fromMap1).toBe(testValue1);

    const fromMap2 = adapter.get(map, 1);
    expect(fromMap2).toBe(testValue2);

    expect(map.size).toBe(2);
  });

  it('sets values at the max depth of the tree', () => {
    class TestAdapter<K extends Key, V> extends MapAdapter<K, V> {
      protected maxDepth = 3;
    }

    const adapter = new TestAdapter<string, number>();
    const map = adapter.create();

    for (let i = 0; i < 20; i++) {
      adapter.set(map, i.toString(), i);
      expect(adapter.get(map, i.toString())).toEqual(i);
    }
  });

  it('replaces a value in all node types', () => {
    class TestAdapter<K extends Key, V> extends MapAdapter<K, V> {
      protected maxDepth = 3;
    }

    const adapter = new TestAdapter<string, string>();
    const map = adapter.create();

    for (let i = 0; i < 20; i++) {
      adapter.set(map, i.toString(), i.toString());
      expect(adapter.get(map, i.toString())).toEqual(i.toString());
    }

    for (let i = 0; i < 20; i++) {
      adapter.set(map, i.toString(), i + '_updated');
      expect(adapter.get(map, i.toString())).toEqual(i + '_updated');
    }
  });

  it('removes by key', () => {
    const adapter = new MapAdapter();
    const map = adapter.create();
    const testValue = { testKey: 'test value' };

    adapter.set(map, 1, testValue);
    expect(adapter.get(map, 1)).toBe(testValue);
    expect(map.size).toBe(1);

    adapter.remove(map, 1);
    expect(adapter.get(map, 1)).toBeUndefined();
    expect(map.size).toBe(0);
  });

  it('removes by key with multiple items sharing the same hash code', () => {
    const adapter = new MapAdapter();
    const map = adapter.create();
    jest.spyOn(hash, 'hash').mockImplementation(() => {
      return 987654321;
    });

    const testValue1 = { testKey: 'test value' };
    const testValue2 = { testKey: 'test value 2' };

    adapter.set(map, 0, testValue1);
    adapter.set(map, 1, testValue2);

    const fromMap1 = adapter.get(map, 0);
    expect(fromMap1).toBe(testValue1);

    const fromMap2 = adapter.get(map, 1);
    expect(fromMap2).toBe(testValue2);
    expect(map.size).toBe(2);

    adapter.remove(map, 0);
    expect(adapter.get(map, 0)).toBeUndefined();
    expect(map.size).toBe(1);

    adapter.remove(map, 1);
    expect(adapter.get(map, 1)).toBeUndefined();
    expect(map.size).toBe(0);
  });

  it('removes a non-existent item', () => {
    const adapter = new MapAdapter();
    const map = adapter.create();

    adapter.remove(map, 1);

    expect(adapter.has(map, 1)).toBe(false);
  });

  it('updates an item', () => {
    const adapter = new MapAdapter<number, typeof testValue>();
    const map = adapter.create();
    const testValue = { testKey: 'test value' };

    adapter.set(map, 1, testValue);
    adapter.update(map, 1, item => { item.testKey = 'asdf'; });

    expect(adapter.get(map, 1)).toEqual({ testKey: 'asdf' });
  });

  it('updates by key with multiple items sharing the same hash code', () => {
    const adapter = new MapAdapter<number, typeof testValue1>();
    const map = adapter.create();
    jest.spyOn(hash, 'hash').mockImplementation(() => {
      return 987654321;
    });

    const testValue1 = { testKey: 'test value' };
    const testValue2 = { testKey: 'test value 2' };

    adapter.set(map, 0, testValue1);
    adapter.set(map, 1, testValue2);

    adapter.update(map, 0, item => { item.testKey += ' a'; });
    adapter.update(map, 1, item => { item.testKey += ' b'; });

    expect(adapter.get(map, 0)).toEqual({ testKey: 'test value a' });
    expect(adapter.get(map, 1)).toEqual({ testKey: 'test value 2 b' });
  });

  it('updates an item by returning a different value', () => {
    const adapter = new MapAdapter<number, typeof testValue>();
    const map = adapter.create();
    const testValue = { testKey: 'test value' };

    adapter.set(map, 1, testValue);
    adapter.update(map, 1, () => ({ testKey: 'asdf' }));

    expect(adapter.get(map, 1)).toEqual({ testKey: 'asdf' });
  });

  it('does not update a non-existent item', () => {
    const adapter = new MapAdapter<number, typeof testValue>();
    const map = adapter.create();
    const testValue = { testKey: 'test value' };

    adapter.update(map, 1, () => ({ testKey: 'asdf' }));

    expect(adapter.get(map, 1)).toBeUndefined();
  });

  it('updates an item at maxDepth', () => {
    class TestAdapter<K extends Key, V> extends MapAdapter<K, V> {
      protected maxDepth = 3;
    }

    const adapter = new TestAdapter<string, string>();
    const map = adapter.create();

    for (let i = 0; i < 20; i++) {
      adapter.set(map, i.toString(), i.toString());
      expect(adapter.get(map, i.toString())).toEqual(i.toString());
    }

    adapter.update(map, '0', (item) => item + '_updated');

    expect(adapter.get(map, '0')).toEqual('0_updated');
  });

  it('iterates through map entries', () => {
    const adapter = new MapAdapter<number, typeof testValue>();
    const map = adapter.create();
    const testValue = { x: 0, value: 'test value' };

    for (let i = 1; i <= 20; i++) {
      adapter.set(map, i, { ...testValue, x: i });
    }

    // Get coverage on "if (child === undefined) {" in map.ts.
    adapter.remove(map, 1);

    expect(Array.from(adapter.getIterable(map)).sort((a, b) => a[1].x - b[1].x)).toEqual(range(2, 20).map(i => ([ i, { x: i, value: 'test value' }])));
  });

  it('iterates through maxDepth map entries', () => {
    class TestAdapter<K extends Key, V> extends MapAdapter<K, V> {
      protected maxDepth = 3;
    }

    const adapter = new TestAdapter<number, typeof testValue>();
    const map = adapter.create();
    const testValue = { x: 0, value: 'test value' };

    for (let i = 1; i <= 20; i++) {
      adapter.set(map, i, { ...testValue, x: i });
    }

    expect(Array.from(adapter.getIterable(map)).sort((a, b) => a[1].x - b[1].x)).toEqual(range(1, 20).map(i => ([ i, { x: i, value: 'test value' }])));
  });

  it('iterates through map values', () => {
    const adapter = new MapAdapter<number, typeof testValue>();
    const map = adapter.create();
    const testValue = { x: 0, value: 'test value' };

    for (let i = 1; i <= 20; i++) {
      adapter.set(map, i, { ...testValue, x: i });
    }

    expect(Array.from(adapter.getValuesIterable(map)).sort((a, b) => a.x - b.x)).toEqual(range(1, 20).map(i => ({ x: i, value: 'test value' })));
  });

  it('iterates through map keys', () => {
    const adapter = new MapAdapter<number, typeof testValue>();
    const map = adapter.create();
    const testValue = { x: 0, value: 'test value' };

    for (let i = 1; i <= 20; i++) {
      adapter.set(map, i, { ...testValue, x: i });
    }

    expect(Array.from(adapter.getKeysIterable(map)).sort((a, b) => a - b)).toEqual(range(1, 20));
  });

  it('determines a key exists using has', () => {
    const adapter = new MapAdapter<string, number>();
    const map = adapter.create();

    adapter.set(map, 'test', 10);

    expect(adapter.has(map, 'test')).toBe(true);
  });

  it('determines a key does not exist using has', () => {
    const adapter = new MapAdapter<string, number>();
    const map = adapter.create();

    expect(adapter.has(map, 'test')).toBe(false);
  });

  it('determines an existing key with hash conflict exists', () => {
    const adapter = new MapAdapter<string, number>();
    const map = adapter.create();
    jest.spyOn(hash, 'hash').mockImplementation(() => {
      return 987654321;
    });

    adapter.set(map, 'test', 10);
    adapter.set(map, 'test1', 11);

    expect(adapter.has(map, 'test')).toBe(true);
  });

  it('determines a non-existent key with hash conflict does not exist', () => {
    const adapter = new MapAdapter<string, number>();
    const map = adapter.create();
    jest.spyOn(hash, 'hash').mockImplementation(() => {
      return 987654321;
    });

    adapter.set(map, 'test', 10);

    expect(adapter.has(map, 'does not exist')).toBe(false);
  });

  it('iterables can be iterated multiple times', () => {
    const adapter = new MapAdapter<number, typeof testValue>();
    const map = adapter.create();
    const testValue = { x: 0, value: 'test value' };

    for (let i = 1; i <= 20; i++) {
      adapter.set(map, i, { ...testValue, x: i });
    }

    const iterable = adapter.getIterable(map);
    const keysIterable = adapter.getKeysIterable(map);
    const valuesIterable = adapter.getValuesIterable(map);

    expect(Array.from(iterable)).toEqual(Array.from(iterable));
    expect(Array.from(keysIterable)).toEqual(Array.from(keysIterable));
    expect(Array.from(valuesIterable)).toEqual(Array.from(valuesIterable));

    expect(Array.from(iterable).length).toBeGreaterThan(0);
  });

  describe('asReadonlyMap', () => {
    const adapter = new MapAdapter<string, number>();
    const map = adapter.create();

    for (let i = 1; i <= 9; i++) {
      adapter.set(map, `data ${i}`, i);
    }

    const readonlyMap = adapter.asReadonlyMap(map);

    it('iterates', () => {
      expect(Array.from(readonlyMap).sort((a, b) => a[1] - b[1])).toEqual(range(1, 9).map((n) => [`data ${n}`, n]));
    });

    it('gets entries', () => {
      expect(Array.from(readonlyMap.entries()).sort((a, b) => a[1] - b[1])).toEqual(range(1, 9).map((n) => [`data ${n}`, n]));
    });

    it('gets keys', () => {
      expect(Array.from(readonlyMap.keys()).sort()).toEqual(range(1, 9).map((n) => `data ${n}`));
    });

    it('gets values', () => {
      expect(Array.from(readonlyMap.values()).sort()).toEqual(range(1, 9));
    });

    it('can be iterated multiple times', () => {
      expect(Array.from(readonlyMap)).toEqual(Array.from(readonlyMap));
      expect(Array.from(readonlyMap.entries())).toEqual(Array.from(readonlyMap.entries()));
      expect(Array.from(readonlyMap.keys())).toEqual(Array.from(readonlyMap.keys()));
      expect(Array.from(readonlyMap.values())).toEqual(Array.from(readonlyMap.values()));
    });

    it('foreaches', () => {
      const foreached: Array<{key: string, value: number}> = [];

      readonlyMap.forEach((value, key) => {
        foreached.push({key, value});
      });

      expect(foreached.sort((a, b) => a.value - b.value)).toEqual(range(1, 9).map((n) => {
        return { key: `data ${n}`, value: n };
      }));
    });

    it('gets a value', () => {
      expect(readonlyMap.get('data 5')).toEqual(5);
    });

    it('indicates when it has an item', () => {
      expect(readonlyMap.has('data 5')).toBe(true);
    });

    it('indicates when it does not have an item', () => {
      expect(readonlyMap.has('data 99')).toBe(false);
    });

    it('has the right size', () => {
      expect(readonlyMap.size).toBe(9);
    });
  });

  describe('keysAsReadonlySet', () => {
    const adapter = new MapAdapter<number, string>();
    const sortedMap = adapter.create();

    for (let i = 1; i <= 9; i++) {
      adapter.set(sortedMap, i, `data ${i}`);
    }

    const readonlySet = adapter.keysAsReadonlySet(sortedMap);

    it('iterates', () => {
      expect(Array.from(readonlySet).sort()).toEqual(range(1, 9));
    });

    it('gets entries', () => {
      expect(Array.from(readonlySet.entries()).sort((a, b) => a[0] - b[0])).toEqual(range(1, 9).map((n) => [n, n]));
    });

    it('gets keys', () => {
      expect(Array.from(readonlySet.keys()).sort()).toEqual(range(1, 9));
    });

    it('gets values', () => {
      expect(Array.from(readonlySet.values()).sort()).toEqual(range(1, 9));
    });

    it('can be iterated multiple times', () => {
      expect(Array.from(readonlySet)).toEqual(Array.from(readonlySet));
      expect(Array.from(readonlySet.entries())).toEqual(Array.from(readonlySet.entries()));
      expect(Array.from(readonlySet.keys())).toEqual(Array.from(readonlySet.keys()));
      expect(Array.from(readonlySet.values())).toEqual(Array.from(readonlySet.values()));
    });

    it('foreaches', () => {
      const foreached: number[] = [];

      readonlySet.forEach((key) => {
        foreached.push(key);
      });

      expect(foreached.sort()).toEqual(range(1, 9));
    });

    it('indicates when it has an item', () => {
      expect(readonlySet.has(5)).toBe(true);
    });

    it('indicates when it does not have an item', () => {
      expect(readonlySet.has(99)).toBe(false);
    });

    it('has the right size', () => {
      expect(readonlySet.size).toBe(9);
    });
  });

  describe.each([false, true])('missing keys (Immer: %s)', useImmer => {
    it('does not delete an existing entry when removing an absent key with the same hash prefix', () => {
      const adapter = new MapAdapter<number, string>();
      const original = adapter.create();
      adapter.set(original, 1, 'one');

      // 1 and 17 share the first four hash bits, but are different keys.
      const result = mutate(original, useImmer, draft => adapter.remove(draft, 17));

      expect(Array.from(adapter.getIterable(result))).toEqual([[1, 'one']]);
      expect(adapter.getSize(result)).toBe(1);
      if (useImmer) expect(result).toBe(original);
    });

    it('does not call the updater for an absent key sharing a single-value leaf', () => {
      const adapter = new MapAdapter<number, string>();
      const original = adapter.create();
      adapter.set(original, 1, 'one');
      const updater = jest.fn(() => 'changed');

      const result = mutate(original, useImmer, draft => {
        expect(adapter.update(draft, 17, updater)).toBeUndefined();
      });

      expect(updater).not.toHaveBeenCalled();
      expect(Array.from(adapter.getIterable(result))).toEqual([[1, 'one']]);
      if (useImmer) expect(result).toBe(original);
    });

    it('does not create an uncounted entry when updating an absent key in a collision bucket', () => {
      const adapter = new MapAdapter<number, string>();
      const original = adapter.create();
      // The trie uses the low 28 bits before falling back to a collision bucket.
      adapter.set(original, 1, 'one');
      adapter.set(original, 1 + 2 ** 28, 'two');
      const missing = 1 + 2 * 2 ** 28;
      const updater = jest.fn(() => 'ghost');

      const result = mutate(original, useImmer, draft => {
        adapter.update(draft, missing, updater);
      });

      expect(adapter.has(result, missing)).toBe(false);
      expect(updater).not.toHaveBeenCalled();
      expect(Array.from(adapter.getIterable(result))).toHaveLength(2);
      expect(adapter.getSize(result)).toBe(2);
    });
  });

  describe('Map serialization and numeric keys', () => {
    it('can iterate a JSON round-tripped map containing only JSON-safe keys and values', () => {
      const adapter = new MapAdapter<number, string>();
      const map = adapter.create();
      adapter.set(map, 1, 'one');
      const restored = JSON.parse(JSON.stringify(map)) as typeof map;

      expect(Array.from(adapter.getIterable(restored))).toEqual([[1, 'one']]);
    });

    it('can query and insert into an empty hash slot after a JSON round trip', () => {
      const adapter = new MapAdapter<number, string>();
      const map = adapter.create();
      adapter.set(map, 1, 'one');
      const restored = JSON.parse(JSON.stringify(map)) as typeof map;

      expect(adapter.has(restored, 0)).toBe(false);
      expect(adapter.get(restored, 0)).toBeUndefined();
      adapter.set(restored, 0, 'zero');
      expect(adapter.get(restored, 0)).toBe('zero');
      expect(adapter.getSize(restored)).toBe(2);
    });

    it('can retrieve a NaN numeric key immediately after inserting it', () => {
      const adapter = new MapAdapter<number, string>();
      const map = adapter.create();
      adapter.set(map, NaN, 'not a number');

      expect(adapter.has(map, NaN)).toBe(true);
      expect(adapter.get(map, NaN)).toBe('not a number');
      adapter.set(map, NaN, 'replacement');
      expect(adapter.getSize(map)).toBe(1);
      expect(Array.from(adapter.getIterable(map))).toEqual([[NaN, 'replacement']]);
    });

    it.each(['constructor', 'toString', '__proto__'])('does not invent the key %s in a JSON-restored collision bucket', key => {
      const adapter = new MapAdapter<number | string, string>();
      const map = adapter.create();
      const prefix = hash.hash(key) & 0x0fffffff;
      adapter.set(map, prefix, 'first');
      adapter.set(map, prefix + 2 ** 28, 'second');
      expect(adapter.has(map, key)).toBe(false);
      const restored = JSON.parse(JSON.stringify(map)) as typeof map;

      expect(adapter.has(restored, key)).toBe(false);
      adapter.remove(restored, key);
      expect(adapter.getSize(restored)).toBe(2);
    });
  });

  // A copied or JSON-restored bucket is an ordinary object, where a `__proto__`
  // property would become the object's prototype if it were not escaped.
  describe('Map __proto__ key in a collision bucket', () => {
    it('drafts every prototype-name value safely after JSON restoration', () => {
      jest.spyOn(hash, 'hash').mockReturnValue(0);
      const adapter = new MapAdapter<string, {items: number[]}>();
      const keys = [...Object.getOwnPropertyNames(Object.prototype), '\0__proto__', '\0\0__proto__', '\0', 'ordinary'];
      const map = adapter.create();
      keys.forEach((key, index) => adapter.set(map, key, {items: [index]}));
      const original: typeof map = JSON.parse(JSON.stringify(map));
      const before = JSON.stringify(original);

      const updated = produce(original, (draft: typeof map) => {
        keys.forEach(key => adapter.update(draft, key, value => { value.items.push(42); }));
      });

      keys.forEach((key, index) => {
        expect(adapter.get(updated, key)).toEqual({items: [index, 42]});
        expect(adapter.get(original, key)).toEqual({items: [index]});
      });
      expect(JSON.stringify(original)).toBe(before);
      expect(Array.from(adapter.getIterable(updated))).toHaveLength(keys.length);
      const empty = produce(updated, (draft: typeof map) => keys.forEach(key => adapter.remove(draft, key)));
      expect(adapter.getSize(empty)).toBe(0);
      expect(Array.from(adapter.getIterable(empty))).toEqual([]);
      expect(adapter.getSize(updated)).toBe(keys.length);
    });

    it('keeps a __proto__ key when Immer copies its collision bucket', () => {
      const adapter = new MapAdapter<number | string, string>();
      const original = adapter.create();
      const key = '__proto__';
      const prefix = hash.hash(key) & 0x0fffffff;
      adapter.set(original, prefix, 'first');
      adapter.set(original, key, 'proto value');

      const result = produce(original, draft => adapter.set(draft, prefix + 2 ** 28, 'third'));

      expect(adapter.has(result, key)).toBe(true);
      expect(adapter.get(result, key)).toBe('proto value');
      expect(adapter.getSize(result)).toBe(3);
      expect(Array.from(adapter.getIterable(result)).sort()).toEqual([
        [key, 'proto value'],
        [prefix, 'first'],
        [prefix + 2 ** 28, 'third'],
      ].sort());
      expect(adapter.get(original, key)).toBe('proto value');
    });
  });

  describe('readonly views after mutation or partial iteration', () => {
    function setup() {
      const adapter = new MapAdapter<number, number>();
      const map = adapter.create();
      return {add: (key: number) => adapter.set(map, key, key),
        map: adapter.asReadonlyMap(map), set: adapter.keysAsReadonlySet(map)};
    }

    it.each(['map', 'set'] as const)('reports the current size of the %s view after mutation', view => {
      const fixture = setup();
      fixture.add(1);

      expect(fixture[view].has(1)).toBe(true);
      expect(Array.from(fixture[view].values())).toEqual([1]);
      expect(fixture[view].size).toBe(1);
    });

    it.each(['map', 'set'] as const)('resumes a partially consumed %s iterator instead of restarting it', view => {
      const fixture = setup();
      fixture.add(1);
      fixture.add(2);
      const expected = Array.from(fixture[view].values());
      const iterator = fixture[view].values();
      expect(iterator.next().value).toBe(expected[0]);

      expect(Array.from(iterator)).toEqual(expected.slice(1));
      expect(iterator[Symbol.iterator]()).toBe(iterator);
      expect(iterator.next().done).toBe(true);
    });
  });

  describe('collision buckets with mixed key types', () => {
    // All three keys share the low 28 hash bits, so they are stored in one
    // collision bucket. The number's decimal string equals the string key, and
    // buckets index entries by property name.
    const numberKey = 19664502.25;
    const stringKey = '19664502.25';
    const bucketNeighbor = 268435430;

    it('uses real hashes that place the keys in one bucket', () => {
      const low28 = (key: Key) => hash.hash(key) & 0xfffffff;
      expect(low28(stringKey)).toBe(low28(numberKey));
      expect(low28(bucketNeighbor)).toBe(low28(numberKey));
    });

    it('keeps a number key and its decimal-string twin as separate entries', () => {
      const adapter = new MapAdapter<Key, string>();
      const map = adapter.create();

      adapter.set(map, numberKey, 'number');
      adapter.set(map, stringKey, 'string');

      expect(adapter.getSize(map)).toBe(2);
      expect(adapter.get(map, numberKey)).toBe('number');
      expect(adapter.get(map, stringKey)).toBe('string');
      expect(Array.from(adapter.getIterable(map))).toHaveLength(2);
    });

    it('does not find, update or remove a number entry through its string twin', () => {
      const adapter = new MapAdapter<Key, string>();
      const map = adapter.create();
      adapter.set(map, numberKey, 'number');
      adapter.set(map, bucketNeighbor, 'neighbor');
      const updater = jest.fn(() => 'changed');

      expect(adapter.has(map, stringKey)).toBe(false);
      expect(adapter.get(map, stringKey)).toBeUndefined();
      expect(adapter.update(map, stringKey, updater)).toBeUndefined();
      adapter.remove(map, stringKey);

      expect(updater).not.toHaveBeenCalled();
      expect(adapter.get(map, numberKey)).toBe('number');
      expect(adapter.getSize(map)).toBe(2);
    });

    it.each([
      {first: numberKey, second: stringKey},
      {first: stringKey, second: numberKey},
    ])('keeps both twins through removal, re-insertion and JSON ($first first)', ({first, second}) => {
      const adapter = new MapAdapter<Key, string>();
      let map = adapter.create();
      adapter.set(map, first, 'first');
      adapter.set(map, second, 'second');

      adapter.remove(map, first);
      expect(adapter.has(map, first)).toBe(false);
      expect(adapter.get(map, second)).toBe('second');

      adapter.set(map, first, 'again');
      map = JSON.parse(JSON.stringify(map));

      expect(adapter.getSize(map)).toBe(2);
      expect(adapter.get(map, first)).toBe('again');
      expect(adapter.get(map, second)).toBe('second');
      expect(Array.from(adapter.getIterable(map))).toEqual(expect.arrayContaining([[first, 'again'], [second, 'second']]));
      adapter.update(map, second, () => 'updated');
      expect(adapter.get(map, second)).toBe('updated');
      expect(adapter.get(map, first)).toBe('again');

      // `first` now occupies the secondary name; removing it leaves `second`.
      adapter.remove(map, first);
      expect(adapter.has(map, first)).toBe(false);
      expect(adapter.get(map, second)).toBe('updated');
      expect(adapter.getSize(map)).toBe(1);
    });
  });

  describe('JSON round trip of undefined values', () => {
    // JSON drops `value: undefined`, leaving `{key}`. Iteration must still
    // recognize that object as an entry rather than a collision bucket.
    it.each([
      {placement: 'a single-value leaf', keys: [1, 2]},
      {placement: 'a collision bucket', keys: [1, 1 + (1 << 28)]},
    ])('iterates an undefined value stored in $placement', ({keys}) => {
      const adapter = new MapAdapter<number, string | undefined>();
      const map = adapter.create();
      adapter.set(map, keys[0], undefined);
      adapter.set(map, keys[1], 'defined');

      const restored = JSON.parse(JSON.stringify(map));

      expect(Array.from(adapter.getIterable(restored))).toEqual(expect.arrayContaining([
        [keys[0], undefined],
        [keys[1], 'defined'],
      ]));
      expect(adapter.has(restored, keys[0])).toBe(true);
    });
  });

  describe('removing and re-adding a bucket key in one produce', () => {
    it.each([
      {kind: 'number', keys: [1, 1 + (1 << 28)] as Key[]},
      {kind: 'string', keys: ['Aa', 'BB'] as Key[]},
    ])('keeps the new value for a $kind key', ({keys}) => {
      const adapter = new MapAdapter<Key, string>();
      const original = produce(adapter.create(), draft => {
        adapter.set(draft, keys[0], 'first');
        adapter.set(draft, keys[1], 'second');
      });
      const target = keys[keys.length - 1];

      const result = produce(original, draft => {
        adapter.remove(draft, target);
        adapter.set(draft, target, 'replacement');
      });

      expect(adapter.get(result, target)).toBe('replacement');
      expect(adapter.get(original, target)).toBe('second');
      expect(adapter.getSize(result)).toBe(2);
    });
  });

  describe('iterating after most keys were removed', () => {
    // Removing every key not divisible by 10 empties whole subtrees (every odd
    // root slot, for example). The iterator must skip them without using stack
    // proportional to the number of empty slots.
    it('iterates the remaining keys of a large sparse map', () => {
      const adapter = new MapAdapter<number, number>();
      const map = adapter.create();
      for (let i = 0; i < 100000; i++) adapter.set(map, i, i);
      for (let i = 0; i < 100000; i++) if (i % 10) adapter.remove(map, i);

      const keys = Array.from(adapter.getKeysIterable(map)).sort((a, b) => a - b);

      expect(keys).toHaveLength(10000);
      expect(keys).toEqual(range(0, 9999).map(i => i * 10));
    });
  });

  describe('repeated removal from one collision bucket', () => {
    // 'Aa' and 'BB' have the same hash and length, so every 14-pair string
    // built from them shares one hash (2^14 distinct colliding keys).
    const collidingKey = (bits: number) => {
      let key = '';
      for (let i = 0; i < 14; i++) key += bits & (1 << i) ? 'BB' : 'Aa';
      return key;
    };
    const churn = (adapter: MapAdapter<string, number>, map: IMap<string, number>) => {
      adapter.set(map, collidingKey(0), 0);
      for (let i = 1; i < 12000; i++) {
        adapter.set(map, collidingKey(i), i);
        adapter.remove(map, collidingKey(i));
      }
    };
    const expectBounded = (adapter: MapAdapter<string, number>, map: IMap<string, number>) => {
      expect(Array.from(adapter.getIterable(map))).toEqual([[collidingKey(0), 0]]);
      expect(adapter.getSize(map)).toBe(1);
      // Removed keys must not be retained in the stored structure.
      const storedEntries = (node: any): number => 'key' in node ? 1
        : 'map' in node ? Object.keys(node.map).length
        : Object.keys(node).reduce((count: number, slot: string) => count + (node[slot] == null ? 0 : storedEntries(node[slot])), 0);
      expect(storedEntries(map.root)).toBe(1);
    };

    it('does not retain removed keys or overflow the stack when iterating', () => {
      const adapter = new MapAdapter<string, number>();
      const map = adapter.create();
      churn(adapter, map);
      expectBounded(adapter, map);
    });

    it('does the same within one produce', () => {
      const adapter = new MapAdapter<string, number>();
      const map = produce(adapter.create(), draft => churn(adapter, draft));
      expectBounded(adapter, map);
    });
  });

  describe('presence checks inside a producer', () => {
    // Presence is read from the state a draft was created from until the
    // draft's keys change. These cover the points where that must stop.
    const adapter = new MapAdapter<number, {count: number}>();
    const filled = () => {
      const map = adapter.create();
      for (let i = 0; i < 200; i++) adapter.set(map, i, {count: i});
      return produce(map, () => {});
    };

    it('sees keys added and removed earlier in the same producer', () => {
      const map = filled();
      const next = produce(map, draft => {
        expect(adapter.has(draft, 7)).toBe(true);
        expect(adapter.has(draft, 999)).toBe(false);
        expect(adapter.get(draft, 999)).toBeUndefined();

        adapter.remove(draft, 7);
        adapter.set(draft, 999, {count: 999});

        expect(adapter.has(draft, 7)).toBe(false);
        expect(adapter.get(draft, 7)).toBeUndefined();
        expect(adapter.update(draft, 7, () => ({count: -1}))).toBeUndefined();
        expect(adapter.has(draft, 999)).toBe(true);
        expect(adapter.get(draft, 999)).toEqual({count: 999});
        expect(adapter.has(draft, 8)).toBe(true);
        expect(adapter.keysAsReadonlySet(draft).has(7)).toBe(false);
      });

      expect(adapter.has(map, 7)).toBe(true);
      expect(adapter.has(next, 7)).toBe(false);
      expect(adapter.has(next, 999)).toBe(true);
      expect(adapter.getSize(next)).toBe(200);
    });

    it('checks presence without reading the trie through the draft', () => {
      const map = filled();
      produce(map, draft => {
        expect(adapter.has(draft, 7)).toBe(true);
        expect(adapter.has(draft, 999)).toBe(false);
        expect(adapter.keysAsReadonlySet(draft).has(8)).toBe(true);
        expect(Array.from(adapter.getKeysIterable(draft))).toHaveLength(200);
        // Nothing has read the root through the draft, so nothing was drafted.
        expect(untouched(draft, 'root')).toBe(map.root);

        adapter.get(draft, 7);
        expect(untouched(draft, 'root')).toBeUndefined();
        expect(adapter.has(draft, 7)).toBe(true);
      });
    });

    it('drafts only the slots an unfinished iteration has reached', () => {
      const map = filled();
      produce(map, draft => {
        for (const [key] of adapter.getIterable(draft)) {
          expect(typeof key).toBe('number');
          break;
        }
        // The root was read through the draft, slot by slot, up to the first entry.
        const root = draft.root;
        const held = (slot: string) => Object.getOwnPropertyDescriptor(root, slot)!.value;
        expect(isDraft(held('#0'))).toBe(true);
        expect(held('#f') === map.root['#f']).toBe(true);
        expect(isDraft(held('#f'))).toBe(false);
      });
    });

    it('returns the same state from a producer that only checks presence or misses', () => {
      const map = filled();
      const next = produce(map, draft => {
        adapter.has(draft, 1);
        adapter.has(draft, 1000);
        adapter.get(draft, 1000);
        adapter.remove(draft, 1000);
        adapter.update(draft, 1000, () => ({count: 0}));
      });
      expect(next).toBe(map);
    });

    it('sees the changes of an outer producer from a nested one, and its own', () => {
      const state = produce({map: filled()}, () => {});
      const next = produce(state, outer => {
        adapter.remove(outer.map, 3);
        adapter.set(outer.map, 500, {count: 500});
        outer.map = produce(outer.map, inner => {
          expect(adapter.has(inner, 3)).toBe(false);
          expect(adapter.has(inner, 500)).toBe(true);
          expect(adapter.has(inner, 4)).toBe(true);
          adapter.remove(inner, 4);
          adapter.set(inner, 501, {count: 501});
          expect(adapter.has(inner, 4)).toBe(false);
          expect(adapter.has(inner, 501)).toBe(true);
        });
        expect(adapter.has(outer.map, 4)).toBe(false);
        expect(adapter.has(outer.map, 501)).toBe(true);
      });
      expect([3, 4, 5, 500, 501].map(key => adapter.has(next.map, key))).toEqual([false, false, true, true, true]);
      expect([3, 4, 5, 500, 501].map(key => adapter.has(state.map, key))).toEqual([true, true, true, false, false]);
    });

    it('checks a nested producer against an outer draft that has not changed', () => {
      const state = produce({map: filled()}, () => {});
      const next = produce(state, outer => {
        outer.map = produce(outer.map, inner => {
          expect(adapter.has(inner, 3)).toBe(true);
          expect(adapter.has(inner, 500)).toBe(false);
          adapter.get(inner, 3)!.count = -3;
        });
      });
      expect(adapter.get(next.map, 3)).toEqual({count: -3});
      expect(adapter.get(state.map, 3)).toEqual({count: 3});
    });
  });

  it('rejects an undefined key, which could not be told from an empty slot', () => {
    const adapter = new MapAdapter<any, string>();
    const map = adapter.create();
    expect(() => adapter.set(map, undefined, 'u')).toThrow(TypeError);
    expect(adapter.getSize(map)).toBe(0);
    expect(Array.from(adapter.getIterable(map))).toEqual([]);
  });

  it('keeps update return values consistent when an updater sets its own key in a collision bucket', () => {
    const adapter = new MapAdapter<number | string, string>();
    for (const [label, keys] of [['single-value leaf', ['a']], ['collision bucket', [260690920, '__proto__']]] as const) {
      const target = keys[keys.length - 1];
      for (const useImmer of [false, true]) {
        let map = adapter.create();
        keys.forEach((key, i) => adapter.set(map, key, `init ${i}`));
        let returned: string | undefined;
        const recipe = (draft: typeof map) => {
          returned = adapter.update(draft, target, () => {
            adapter.set(draft, target, 'fromSet');
            return 'fromReturn';
          });
        };
        if (useImmer) map = produce(map, recipe); else recipe(map);
        expect({label, useImmer, returned, stored: adapter.get(map, target)})
          .toEqual({label, useImmer, returned: 'fromReturn', stored: 'fromReturn'});
      }
    }
  });

  it('promotes the string twin when removing NaN from a shared collision bucket', () => {
    const spy = jest.spyOn(hash, 'hash').mockReturnValue(0);
    try {
      const adapter = new MapAdapter<Key, string>();
      const map = adapter.create();
      adapter.set(map, NaN, 'number');
      adapter.set(map, 'NaN', 'string');

      adapter.remove(map, NaN);

      expect(adapter.has(map, NaN)).toBe(false);
      expect(adapter.has(map, 'NaN')).toBe(true);
      expect(adapter.get(map, 'NaN')).toBe('string');
      expect(adapter.getSize(map)).toBe(1);
      expect(Array.from(adapter.getIterable(map))).toEqual([['NaN', 'string']]);
    } finally {
      spy.mockRestore();
    }
  });

  it('delegates get() and asReadonlyMap().get() through protected lookupEntry for subclasses', () => {
    class LowercaseMapAdapter extends MapAdapter<string, number> {
      protected lookupEntry(map: IMap<string, number>, key: string) {
        return super.lookupEntry(map, key.toLowerCase());
      }
    }
    const adapter = new LowercaseMapAdapter();
    const map = adapter.create();
    adapter.set(map, 'abc', 42);

    expect(adapter.get(map, 'ABC')).toBe(42);
    expect(adapter.asReadonlyMap(map).get('ABC')).toBe(42);
    expect(adapter.update(map, 'ABC', v => v + 1)).toBe(43);
    expect(adapter.get(map, 'ABC')).toBe(43);
  });

  it('stores trie nodes as objects whose slots survive a JSON round trip', () => {
    const adapter = new MapAdapter<number, number>();
    const map = adapter.create();
    for (let i = 0; i < 300; i++) adapter.set(map, i, i);
    for (let i = 0; i < 300; i += 3) adapter.remove(map, i);

    const restored: typeof map = JSON.parse(JSON.stringify(map));

    expect(Array.isArray(map.root)).toBe(false);
    expect(Object.keys(map.root).every(slot => /^#[0-9a-f]$/.test(slot))).toBe(true);
    expect(Array.from(adapter.getIterable(restored))).toEqual(Array.from(adapter.getIterable(map)));
    const next = produce(restored, draft => { adapter.set(draft, 0, 0); adapter.remove(draft, 1); });
    expect(adapter.getSize(next)).toBe(200);
    expect(adapter.has(next, 0) && !adapter.has(next, 1) && adapter.has(next, 2)).toBe(true);
  });
});
