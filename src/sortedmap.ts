import {EntryMapAdapter, IMap, Key} from './map';
import {checkLayout} from './slots';
import {Comparer} from './sortedcollection';
import {isBuilt, isJsonSafe, ISortedIndexNode, LocatedEntry, SortedIndex} from './sortedindex';
import {createReadonlyMap, createReadonlySet, currentOf, isDraft, lazyIterable, readWhole, sameValueZero, untouchedRoot} from './util';

const freeze = Object.freeze;
const hasOwn = Object.prototype.hasOwnProperty;
const propertyIsEnumerable = Object.prototype.propertyIsEnumerable;
const defineProperty = Object.defineProperty;

export interface IKeyWithOrder<K, O> {
  key: K;
  order: O;
}

/**
 * A sorted map is a map (its own `root` and `size`) plus `tree`, an index of
 * (order, key) entries that Immer never drafts (see sortedindex.ts).
 */
export interface ISortedMap<K, V, O=any> extends IMap<K, V> {
  'tree': ISortedIndexNode;
}

export type GetOrderingKey<V, O> = (value: V) => O;

// The index is not drafted, so node size only trades the copying each change
// does (path copying) against tree depth. 32 measured best for both.
const MAX_ITEMS_PER_LEVEL = 32;

// Relational operators treat undefined, NaN and invalid Dates as equal to
// every value, which is not a consistent ordering and corrupts the index. Sort
// them last instead, as Array.prototype.sort does with undefined.
function isUnordered(value: any): boolean {
  return value === undefined || value !== value || (typeof value === 'object' && value instanceof Date && value.getTime() !== value.getTime());
}

function defaultOrderComparer(a: any, b: any): number {
  const aUnordered = isUnordered(a);
  const bUnordered = isUnordered(b);
  if (aUnordered || bUnordered) return aUnordered === bUnordered ? 0 : aUnordered ? 1 : -1;
  // A string is compared with a number as a number, so 9 < '10' < '9', and
  // 'a' ties with every number. Sort all strings after everything else.
  const aString = typeof a === 'string';
  if (aString !== (typeof b === 'string')) return aString ? 1 : -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Reads the index without creating a draft of it. The index is persistent
 * (see sortedindex.ts): changes build a new version and assign it as a whole
 * (see writeTree), so Immer records them as one patch replacing the index.
 */
function readTree(sortedMap: ISortedMap<any, any>): ISortedIndexNode {
  // Keep every access to 'tree' quoted: Closure must preserve the name that
  // readWhole looks up, including when creating and replacing it.
  return readWhole(sortedMap, 'tree')!;
}

/**
 * The ordering key to store, protected from later mutation where that is cheap:
 * an Immer draft is replaced by its current state (which shares unchanged
 * parts with the base state), and a frozen object, such as finished Immer
 * state, is stored as is. Other arrays and plain objects are copied deeply and
 * frozen, keeping their enumerable string and symbol properties, and Dates are
 * copied. Primitives and other objects are stored as is. Objects may therefore
 * still be shared with the caller; see isSharedOrder.
 */
export function snapshotOrder<O>(order: O): O {
  if (order === null || typeof order !== 'object') return order;
  if (isDraft(order)) return currentOf(order as any);
  // Copy Dates even when frozen: Object.freeze does not block Date#setTime.
  if (order instanceof Date) return new Date(order.getTime()) as any as O;
  if (Object.isFrozen(order)) return order;
  let copy: any;
  if (Array.isArray(order)) {
    copy = order.map(snapshotOrder);
  } else {
    const prototype = Object.getPrototypeOf(order);
    if (prototype !== Object.prototype && prototype !== null) return order;
    copy = prototype === null ? Object.create(null) : {};
  }
  // For an array this adds any named properties alongside its elements.
  for (const property of Object.keys(order)) {
    if (hasOwn.call(copy, property)) continue;
    const value = snapshotOrder((order as any)[property]);
    // Assigning an own __proto__ property would set the prototype instead.
    if (property === '__proto__') defineProperty(copy, property, {value, enumerable: true, writable: true, configurable: true});
    else copy[property] = value;
  }
  for (const symbol of Object.getOwnPropertySymbols(order)) {
    if (propertyIsEnumerable.call(order, symbol)) copy[symbol] = snapshotOrder((order as any)[symbol]);
  }
  return freeze(copy);
}

/**
 * Whether a stored order may share an object with the caller's data (any
 * object or function may), so that mutating the caller's ordering key in
 * place can change the stored order too.
 */
function isSharedOrder(order: unknown): boolean {
  return order !== null && (typeof order === 'object' || typeof order === 'function');
}

/**
 * Counts writes per sorted map (or draft of one) while any `update` callback
 * is running, so `update` can tell when its updater changed the same map.
 */
const mapWrites = new WeakMap<object, number>();
let activeUpdates = 0;

function recordWrite(sortedMap: object): void {
  if (activeUpdates > 0) mapWrites.set(sortedMap, (mapWrites.get(sortedMap) || 0) + 1);
}

export class SortedMapAdapter<K extends Key, V, O=any> {
  private getOrderingKey: GetOrderingKey<V, O>;
  private orderComparer: Comparer<O>;
  private mapAdapter = new EntryMapAdapter<K, V>();
  private index: SortedIndex<O>;
  /** What searchableTree returned for restored indexes, for calls that change nothing. */
  private searchableTrees = new WeakMap<ISortedIndexNode, ISortedIndexNode>();

  /**
   * @param args.getOrderingKey Returns the value an entry is sorted by. Entries with equal ordering keys are ordered by
   *                            map key. An object used as an ordering key may be kept by reference (Immer state and
   *                            other frozen objects are; unfrozen arrays, plain objects and Dates are copied), so it
   *                            may be mutated in place only inside an `update` callback for its own entry, and only
   *                            if no other entry's ordering key refers to it, or once its entry is removed or
   *                            replaced. A null ordering key is treated as undefined (sorted last by default).
   * @param args.orderComparer Compares two ordering keys (like Array.sort). Never receives null. Optional.
   * @param args.maxItemsPerLevel Don't set this value; it is only available for use in unit testing.
   */
  constructor(args: {
    getOrderingKey: GetOrderingKey<V, O>,
    orderComparer?: Comparer<O>,
    maxItemsPerLevel?: number,
  }) {
    this.getOrderingKey = args.getOrderingKey;
    this.orderComparer = args.orderComparer || defaultOrderComparer;
    this.index = new SortedIndex<O>(this.orderComparer, args.maxItemsPerLevel || MAX_ITEMS_PER_LEVEL);
  }

  create(): ISortedMap<K, V, O> {
    const map = this.mapAdapter.create();
    return { 'root': map['root'], size: map.size, 'tree': this.index.empty() };
  }

  get(sortedMap: ISortedMap<K ,V, O>, key: K): V|undefined {
    return this.mapAdapter.get(sortedMap, key);
  }

  has(sortedMap: ISortedMap<K ,V, O>, key: K): boolean {
    return this.mapAdapter.has(sortedMap, key);
  }

  /** Iterates in order. DO NOT add or remove items while iterating! */
  getIterable(sortedMap: ISortedMap<K, V, O>, direction: 'forward'|'backward' = 'forward'): Iterable<[K, V]> {
    return this.iterateEntries(sortedMap, direction, (root, key) => [key, this.mapAdapter.getFromRoot(root, key)!] as [K, V]);
  }

  getValuesIterable(sortedMap: ISortedMap<K, V, O>, direction: 'forward'|'backward' = 'forward'): Iterable<V> {
    return this.iterateEntries(sortedMap, direction, (root, key) => this.mapAdapter.getFromRoot(root, key)!);
  }

  getKeysIterable(sortedMap: ISortedMap<K, V, O>): Iterable<K> {
    return lazyIterable(() => this.index.iterate<K>(readTree(sortedMap), false));
  }

  private iterateEntries<R>(
    sortedMap: ISortedMap<K, V, O>,
    direction: 'forward'|'backward',
    project: (root: ISortedMap<K, V, O>['root'], key: K) => R,
  ): Iterable<R> {
    return lazyIterable(() => {
      const root = sortedMap['root'];
      checkLayout(root);
      return this.index.iterate(readTree(sortedMap), direction === 'backward', (key: K) => project(root, key));
    });
  }

  set(sortedMap: ISortedMap<K, V, O>, key: K, value: V): void {
    if (key === undefined) throw new TypeError('A map key must be a number or a string');
    let nextTree: ISortedIndexNode|undefined;
    let prevTree: ISortedIndexNode|undefined;
    const existing = this.mapAdapter.insertOrFind(sortedMap, key, value, () => {
      prevTree = this.searchableTree(sortedMap);
      nextTree = this.index.insert(prevTree, this.orderOf(value), key);
    });

    if (existing === undefined) {
      this.writeTree(sortedMap, prevTree!, nextTree!);
      return;
    }

    const previousValue = existing.value;
    const previousOrder = this.orderOf(previousValue);
    // Re-setting the same object may follow an in-place mutation of its
    // order, which would leave the index stale. Check before changing anything.
    if (previousValue === value && !this.index.contains(this.searchableTree(sortedMap), previousOrder, key)) {
      throw this.notFound(key);
    }
    // Move the index entry first, so a stale index throws before the value
    // changes. Assignment is unconditional, including undefined: it must not
    // use the updater callback's undefined-means-no-replacement convention.
    this.reorder(sortedMap, key, previousOrder, this.orderOf(value));
    existing.value = value;
    recordWrite(sortedMap);
  }

  remove(sortedMap: ISortedMap<K, V, O>, key: K): void {
    // Reading an untouched root avoids drafting the entry and its value just to remove it.
    const originalRoot = untouchedRoot(sortedMap);
    const existing = originalRoot !== undefined
      ? this.mapAdapter.findEntryIn(originalRoot, key)
      : this.mapAdapter.findEntry(sortedMap, key);
    if (existing === undefined) return;

    // Update the index first, so a stale index throws before either half changes.
    const tree = this.searchableTree(sortedMap);
    const updated = this.index.remove(tree, this.orderOf(existing.value), key);
    if (updated === undefined) throw this.notFound(key);
    this.writeTree(sortedMap, tree, updated);
    this.mapAdapter.remove(sortedMap, key);
  }

  /**
   * Updates an entry using an updater function, which may mutate the value or return a replacement. Returns the
   * current value, or undefined if the key is not present. An updater that mutates the entry's ordering key in place
   * must not change the same sorted map before returning.
   */
  update(sortedMap: ISortedMap<K, V, O>, key: K, updater: (item: V) => V|void): void|V {
    const existing = this.mapAdapter.findEntry(sortedMap, key);
    if (existing === undefined) return;

    const previousValue = existing.value;
    // The updater may mutate the value (or its ordering key), so capture the order first.
    const previousOrder = this.orderOf(previousValue);
    // An object ordering key may be shared with the stored order, so the
    // updater could change both in place, hiding the entry. Take it out first.
    let tree: ISortedIndexNode|undefined;
    let without: ISortedIndexNode|undefined;
    let located: LocatedEntry<O>|undefined;
    if (isSharedOrder(previousOrder)) {
      tree = this.searchableTree(sortedMap);
      located = this.index.locate(tree, previousOrder, key);
      without = located === undefined ? undefined : this.index.remove(tree, previousOrder, key);
      if (without === undefined) throw this.notFound(key);
    }
    const writes = mapWrites.get(sortedMap);

    // Brings the map and its index in step with what the updater did.
    const settle = (updated: V|undefined): V|undefined => {
      if (mapWrites.get(sortedMap) !== writes) {
        // The updater changed this map (through an adapter), so `existing`, `tree`,
        // `without` and previousOrder may be out of date.
        const current = this.mapAdapter.findEntry(sortedMap, key);
        if (updated !== undefined && current !== undefined) {
          current.value = updated;
          recordWrite(sortedMap);
        }
        this.writeTree(sortedMap, readTree(sortedMap), this.rebuildIndex(sortedMap));
        return updated !== undefined ? updated : current !== undefined ? current.value : previousValue;
      }

      const value = updated === undefined ? previousValue : updated;
      // Before the value is stored, in case it has no ordering key and this throws.
      const nextOrder = this.orderOf(value);
      if (updated !== undefined) {
        existing.value = updated;
        recordWrite(sortedMap);
      }
      if (without !== undefined) {
        const sameOrder = previousOrder === nextOrder
          || (located!.stored instanceof Date && nextOrder instanceof Date && sameValueZero(located!.stored.getTime(), nextOrder.getTime()));
        const stillOrdered = sameOrder
          && (located!.before === undefined || this.index.compareEntries(nextOrder, key, located!.before.order, located!.before.key) > 0)
          && (located!.after === undefined || this.index.compareEntries(nextOrder, key, located!.after.order, located!.after.key) < 0);
        if (!stillOrdered) this.writeTree(sortedMap, tree!, this.index.insert(without, nextOrder, key));
      } else {
        this.reorder(sortedMap, key, previousOrder, nextOrder);
      }
      return value;
    };

    let result: V|undefined;
    activeUpdates++;
    try {
      result = updater(previousValue) as V|undefined;
    } catch (error) {
      // It may have changed the ordering key before it failed. If the value it
      // left has none, the updater's error is still the one to report.
      try { settle(undefined); } catch (_) { /* see above */ }
      throw error;
    } finally {
      activeUpdates--;
    }
    return settle(result);
  }

  getSize(sortedMap: ISortedMap<K, V, O>): number {
    return sortedMap.size;
  }

  getFirst(sortedMap: ISortedMap<K, V, O>): V|undefined {
    const key = this.index.edgeKey(readTree(sortedMap), false) as K|undefined;
    return key === undefined ? undefined : this.mapAdapter.get(sortedMap, key);
  }

  getLast(sortedMap: ISortedMap<K, V, O>): V|undefined {
    const key = this.index.edgeKey(readTree(sortedMap), true) as K|undefined;
    return key === undefined ? undefined : this.mapAdapter.get(sortedMap, key);
  }

  asReadonlyMap(sortedMap: ISortedMap<K, V, O>): ReadonlyMap<K, V> {
    return createReadonlyMap(this, sortedMap);
  }

  keysAsReadonlySet(sortedMap: ISortedMap<K, V, O>): ReadonlySet<K> {
    return createReadonlySet(this, sortedMap);
  }

  /**
   * The order to index a value by. null is read as undefined: JSON turns an
   * undefined order stored in the index into null, so the two must be one order.
   */
  private orderOf(value: V): O {
    const orderingKey = this.getOrderingKey(value);
    return orderingKey === null ? undefined as any as O : snapshotOrder(orderingKey);
  }

  /**
   * Moves the index entry for key if its order changed. An unchanged order
   * skips the index, unless the stored order is an object other than the new
   * one: the caller may mutate that object once it is replaced.
   */
  private reorder(sortedMap: ISortedMap<K, V, O>, key: K, from: O, to: O): void {
    if (this.orderComparer(from, to) === 0 && (from === to || !isSharedOrder(from))) return;
    const tree = this.searchableTree(sortedMap, key, from);
    const updated = this.index.move(tree, from, to, key);
    if (updated === undefined) throw this.notFound(key);
    this.writeTree(sortedMap, tree, updated);
  }

  /**
   * The index, or if restoring it may have changed its orders (see
   * isJsonSafe), one built from the values the map holds now. The restored
   * index still lists the keys in order, but it cannot be searched.
   *
   * @param key An entry whose value may have changed since it was indexed, if any.
   * @param order The order that entry was indexed by.
   */
  private searchableTree(sortedMap: ISortedMap<K, V, O>, key?: K, order?: O): ISortedIndexNode {
    const tree = readTree(sortedMap);
    if (isBuilt(tree)) return tree;
    let searchable = this.searchableTrees.get(tree);
    if (searchable === undefined) {
      searchable = isJsonSafe(tree) ? tree : this.rebuildIndex(sortedMap, key, order);
      this.searchableTrees.set(tree, searchable);
    }
    return searchable;
  }

  private rebuildIndex(sortedMap: ISortedMap<K, V, O>, changedKey?: K, previousOrder?: O): ISortedIndexNode {
    let tree = this.index.empty();
    // Not through the draft, which would draft every value.
    for (const [key, value] of this.mapAdapter.getIterable(currentOf(sortedMap))) {
      tree = this.index.insert(tree, sameValueZero(key, changedKey) ? previousOrder! : this.orderOf(value), key);
    }
    return tree;
  }

  private writeTree(sortedMap: ISortedMap<K, V, O>, before: ISortedIndexNode, after: ISortedIndexNode): void {
    recordWrite(sortedMap);
    if (after !== before) sortedMap['tree'] = after;
  }

  private notFound(key: K): Error {
    return new Error(`Key ${key} not found in sorted collection`);
  }
}
