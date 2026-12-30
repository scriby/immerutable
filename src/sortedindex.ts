/**
 * The index of sorted maps, and the two indexes of LRU caches: a persistent
 * B+ tree of (order, key) entries.
 *
 * The index is never accessed through Immer drafts. Its entries are keys and
 * ordering keys, so there is nothing in it for Immer to track. Instead (see
 * readTree and writeTree in sortedmap.ts):
 *
 * - The adapter reads the current version without creating drafts.
 * - A change builds a new version, copying only the nodes on the changed path
 *   and freezing them, and assigns its root. Immer does not traverse frozen
 *   objects, so the index costs Immer one property read and one write per
 *   change, however large it is, and unchanged subtrees are shared.
 *
 * Orders must not be null (callers pass undefined instead): a stored null is
 * read as undefined, since JSON turns undefined array elements into null.
 *
 * Leaves hold entries in order. In an interior node, (o[i], k[i]) is a lower
 * bound for the entries under c[i + 1] and an upper bound (exclusive) for
 * those under c[i].
 */

import {Key} from './map';
import {Comparer} from './sortedcollection';

export interface ISortedIndexNode {
  o: ReadonlyArray<any>;
  k: ReadonlyArray<Key>;
  c?: ReadonlyArray<ISortedIndexNode>;
}

export interface LocatedEntry<O> {
  stored: O;
  before?: {order: O, key: Key};
  after?: {order: O, key: Key};
}

interface Split {
  left: ISortedIndexNode;
  order: any;
  key: Key;
  right: ISortedIndexNode;
}

function isSplit(result: ISortedIndexNode | Split): result is Split {
  return (result as Split).right !== undefined;
}

const freeze = Object.freeze;

// Freezing the node is what makes Immer skip it. Its arrays are left unfrozen:
// V8 copies and reads frozen arrays far more slowly, and nothing outside this
// module can reach them.
function makeNode(o: any[], k: Key[], c?: ISortedIndexNode[]): ISortedIndexNode {
  return c === undefined ? freeze({o, k}) : freeze({o, k, c});
}

/**
 * Whether makeNode built a node, rather than it being restored (from JSON or
 * patches, say). A restored node is not frozen, or once Immer has frozen it,
 * its arrays are frozen too.
 */
export function isBuilt(node: ISortedIndexNode): boolean {
  return !Object.isFrozen(node.o) && Object.isFrozen(node);
}

/**
 * Whether an index is sure to be the same after a JSON round trip: finite
 * numbers are. A null may have been an infinity, and a string a Date.
 */
export function isJsonSafe(node: ISortedIndexNode): boolean {
  return node.o.every(Number.isFinite) && node.k.every(key => key !== null) && (node.c === undefined || node.c.every(isJsonSafe));
}

// Stored arrays are copied with spread syntax, never slice or concat: Immer
// freezes the arrays of a state restored from JSON, and V8 slices frozen
// arrays very slowly. Spread copies frozen and unfrozen arrays alike, and
// several times faster than an element-by-element loop. (Arrays just built
// here are not frozen yet, and may be sliced.)
function inserted<T>(array: ReadonlyArray<T>, index: number, value: T): T[] {
  if (index === array.length) return [...array, value];
  const copy = [...array, value];
  for (let i = copy.length - 1; i > index; i--) copy[i] = copy[i - 1];
  copy[index] = value;
  return copy;
}

function removed<T>(array: ReadonlyArray<T>, index: number): T[] {
  const copy = [...array];
  const last = copy.length - 1;
  for (let i = index; i < last; i++) copy[i] = copy[i + 1];
  copy.pop();
  return copy;
}

function copyRange<T>(array: ReadonlyArray<T>, start: number, end: number = array.length): T[] {
  const result: T[] = [];
  for (let i = start; i < end; i++) result.push(array[i]);
  return result;
}

function firstLeaf(node: ISortedIndexNode): ISortedIndexNode {
  while (node.c !== undefined) node = node.c[0];
  return node;
}

function collapseRoot(node: ISortedIndexNode): ISortedIndexNode {
  while (node.c !== undefined && node.c.length === 1) node = node.c[0];
  return node;
}

function makeInterior(children: ISortedIndexNode[]): ISortedIndexNode {
  const o: any[] = [];
  const k: Key[] = [];
  for (let i = 1; i < children.length; i++) {
    const leaf = firstLeaf(children[i]);
    o.push(leaf.o[0]);
    k.push(leaf.k[0]);
  }
  return makeNode(o, k, children);
}

/** A stored order. An undefined order reads back from JSON as null; it is undefined again here. */
function orderAt(node: ISortedIndexNode, index: number): any {
  const order = node.o[index];
  return order === null ? undefined : order;
}

function entryAt(node: ISortedIndexNode, index: number): {order: any, key: Key} {
  return {order: orderAt(node, index), key: node.k[index]};
}

function width(node: ISortedIndexNode): number {
  return node.c === undefined ? node.o.length : node.c.length;
}

/**
 * A total order on keys: numbers (NaN first) before strings, and last null,
 * which JSON turns NaN and the infinities into. -0 and +0 are equal.
 */
function defaultCompareKeys(a: Key, b: Key): number {
  if (a === b) return 0;
  const aType = typeof a;
  if (aType !== typeof b) return aType === 'number' || b === null ? -1 : 1;
  if (a < b) return -1;
  if (a > b) return 1;
  // Only NaN remains.
  return a !== a ? (b !== b ? 0 : -1) : 1;
}

export class SortedIndex<O> {
  private readonly min: number;

  /**
   * @param compareOrders Orders two ordering keys; ties are broken by key.
   * @param max The most entries in a leaf, and children in an interior node.
   * @param compareKeys A total order on keys, in place of the default (numbers, NaN first, before strings).
   */
  constructor(private compareOrders: Comparer<O>|undefined, private max: number, private compareKeys: Comparer<Key> = defaultCompareKeys) {
    // Merging two minimal nodes must fit in one, and every node other than
    // the root needs at least two children for removals to rebalance.
    if (max < 4) throw new Error('maxItemsPerLevel must be at least 4');
    this.min = max >> 1;
  }

  empty(): ISortedIndexNode {
    return makeNode([], []);
  }

  /** Adds an entry, which must not already be present. */
  insert(root: ISortedIndexNode, order: O, key: Key): ISortedIndexNode {
    const result = this.insertInto(root, order, key);
    if (!isSplit(result)) return result;
    return makeNode([result.order], [result.key], [result.left, result.right]);
  }

  /** Removes an entry. Returns undefined if it is not present. */
  remove(root: ISortedIndexNode, order: O, key: Key): ISortedIndexNode|undefined {
    const result = this.removeFrom(root, order, key);
    return result === undefined ? undefined : collapseRoot(result);
  }

  /** Removes the first count entries from the index in one pass along the left edge. */
  dropFirst(root: ISortedIndexNode, count: number): ISortedIndexNode {
    if (count <= 0) return root;
    let remaining = count;
    const drop = (node: ISortedIndexNode): ISortedIndexNode|undefined => {
      if (remaining === 0) return node;
      if (node.c === undefined) {
        if (remaining >= node.k.length) {
          remaining -= node.k.length;
          return undefined;
        }
        const cut = remaining;
        remaining = 0;
        return makeNode(copyRange(node.o, cut), copyRange(node.k, cut));
      }
      for (let i = 0; i < node.c.length; i++) {
        const firstKept = drop(node.c[i]);
        if (firstKept !== undefined) return makeInterior(this.fixChildren([firstKept, ...node.c.slice(i + 1)]));
      }
      return undefined;
    };
    const result = drop(root);
    return result === undefined ? this.empty() : collapseRoot(result);
  }

  /**
   * Removes a batch of keys from a key-ordered index (compareOrders === undefined)
   * in one pass, avoiding repeated root-to-leaf copies.
   */
  removeKeys(root: ISortedIndexNode, keys: ReadonlyArray<Key>): ISortedIndexNode {
    if (keys.length === 0) return root;
    if (keys.length === 1) return this.remove(root, undefined as any as O, keys[0]) || root;
    const sorted = [...keys].sort(this.compareKeys);
    let cursor = 0;
    const prune = (node: ISortedIndexNode): ISortedIndexNode|undefined => {
      if (cursor >= sorted.length) return node;
      if (node.c === undefined) {
        const nk = node.k;
        const no = node.o;
        let o: any[]|undefined;
        let k: Key[]|undefined;
        for (let i = 0; i < nk.length; i++) {
          const cur = nk[i];
          while (cursor < sorted.length && this.compareKeys(sorted[cursor], cur) < 0) cursor++;
          if (cursor < sorted.length && this.compareKeys(sorted[cursor], cur) === 0) {
            if (k === undefined) {
              o = copyRange(no, 0, i);
              k = copyRange(nk, 0, i);
            }
            cursor++;
          } else if (k !== undefined) {
            o!.push(no[i]);
            k.push(cur);
          }
        }
        if (k === undefined) return node;
        return k.length === 0 ? undefined : makeNode(o!, k);
      }
      const children = node.c;
      const separators = node.k;
      const surviving: ISortedIndexNode[] = [];
      let changed = false;
      for (let i = 0; i < children.length; i++) {
        // Visit child when the next key to remove is not strictly past its right
        // separator (including equality so duplicate restored keys on both sides
        // of a separator are each removed).
        const visit = cursor < sorted.length
          && (i === separators.length || this.compareKeys(sorted[cursor], separators[i]) <= 0);
        const child = visit ? prune(children[i]) : children[i];
        if (child !== children[i]) changed = true;
        if (child !== undefined) surviving.push(child);
      }
      if (!changed) return node;
      if (surviving.length === 0) return undefined;
      return makeInterior(this.fixChildren(surviving));
    };
    const result = prune(root);
    return result === undefined ? this.empty() : collapseRoot(result);
  }

  /** Changes an entry's order. Returns undefined if the entry is not present. */
  move(root: ISortedIndexNode, from: O, to: O, key: Key): ISortedIndexNode|undefined {
    const without = this.remove(root, from, key);
    return without === undefined ? undefined : this.insert(without, to, key);
  }

  contains(root: ISortedIndexNode, order: O, key: Key): boolean {
    const leaf = this.leafFor(root, order, key);
    return this.position(leaf, order, key) >= 0;
  }

  /** Compares two (order, key) entries using this index's ordering. */
  compareEntries(orderA: O, keyA: Key, orderB: O, keyB: Key): number {
    return (this.compareOrders === undefined ? 0 : this.compareOrders(orderA, orderB)) || this.compareKeys(keyA, keyB);
  }

  /**
   * Locates (order, key) and returns its stored order together with its
   * immediate predecessor and successor in the index, or undefined if absent.
   */
  locate(root: ISortedIndexNode, order: O, key: Key): LocatedEntry<O>|undefined {
    // The nearest subtree to the left of the path, and the first entry to the
    // right of it, which the separator there is a copy of.
    let left: ISortedIndexNode|undefined;
    let after: {order: O, key: Key}|undefined;
    let node = root;
    while (node.c !== undefined) {
      const index = this.childIndex(node, order, key);
      if (index > 0) left = node.c[index - 1];
      if (index < node.k.length) after = entryAt(node, index);
      node = node.c[index];
    }
    const pos = this.position(node, order, key);
    if (pos < 0) return undefined;

    let before: {order: O, key: Key}|undefined;
    if (pos > 0) {
      before = entryAt(node, pos - 1);
    } else if (left !== undefined) {
      while (left.c !== undefined) left = left.c[left.c.length - 1];
      before = entryAt(left, left.k.length - 1);
    }
    if (pos + 1 < node.k.length) after = entryAt(node, pos + 1);
    return {stored: orderAt(node, pos), before, after};
  }

  /**
   * The stored order of the entry found for (order, key), or undefined if
   * there is none: for an index whose comparer ignores part of the order.
   */
  storedOrder(root: ISortedIndexNode, order: O, key: Key): O|undefined {
    const leaf = this.leafFor(root, order, key);
    const index = this.position(leaf, order, key);
    return index < 0 ? undefined : orderAt(leaf, index);
  }

  /**
   * Replaces the stored order of the entry found for (order, key), leaving it
   * where it is: for an index whose comparer ignores the difference. Returns
   * the new index and the order replaced, or undefined if there is no entry.
   */
  replaceOrder(root: ISortedIndexNode, order: O, key: Key, replacement: O): {index: ISortedIndexNode, previous: O}|undefined {
    let previous: O|undefined;
    const replace = (node: ISortedIndexNode): ISortedIndexNode|undefined => {
      if (node.c === undefined) {
        const index = this.position(node, order, key);
        if (index < 0) return undefined;
        previous = orderAt(node, index);
        const o = [...node.o];
        o[index] = replacement;
        return makeNode(o, node.k as Key[]);
      }
      const index = this.childIndex(node, order, key);
      const child = replace(node.c[index]);
      if (child === undefined) return undefined;
      const c = [...node.c];
      c[index] = child;
      let o = node.o as any[];
      // A separator is a copy of the first entry of the child after it.
      if (index > 0 && this.compareKeys(node.k[index - 1], key) === 0) {
        o = [...o];
        o[index - 1] = replacement;
      }
      return makeNode(o, node.k as Key[], c);
    };
    const replaced = replace(root);
    return replaced === undefined ? undefined : {index: replaced, previous: previous as O};
  }

  /** The first (or last) key, or undefined when empty. */
  edgeKey(root: ISortedIndexNode, last: boolean): Key|undefined {
    let node = root;
    while (node.c !== undefined) node = node.c[last ? node.c.length - 1 : 0];
    return node.k[last ? node.k.length - 1 : 0];
  }

  /** The first count entries, in order. */
  firstEntries(root: ISortedIndexNode, count: number): {orders: O[], keys: Key[]} {
    const orders: O[] = [], keys: Key[] = [];
    const visit = (node: ISortedIndexNode) => {
      if (node.c !== undefined) {
        for (let i = 0; i < node.c.length && keys.length < count; i++) visit(node.c[i]);
      } else {
        for (let i = 0; i < node.k.length && keys.length < count; i++) {
          orders.push(orderAt(node, i));
          keys.push(node.k[i]);
        }
      }
    };
    visit(root);
    return {orders, keys};
  }

  /** Iterates keys in order (or reverse order), optionally projecting each one. */
  iterate<R = Key>(root: ISortedIndexNode, backward: boolean, project?: (key: any) => R): Iterable<R> {
    return {
      [Symbol.iterator]: (): Iterator<R> => {
        const nodes: ISortedIndexNode[] = [];
        const positions: number[] = [];
        let leaf: ReadonlyArray<Key> = [];
        let index = 0;

        const descend = (node: ISortedIndexNode) => {
          while (node.c !== undefined) {
            const first = backward ? node.c.length - 1 : 0;
            nodes.push(node);
            positions.push(first);
            node = node.c[first];
          }
          leaf = node.k;
          index = backward ? leaf.length - 1 : 0;
        };
        descend(root);

        return {
          next: (): IteratorResult<R> => {
            for (;;) {
              if (index >= 0 && index < leaf.length) {
                const key = leaf[index];
                index += backward ? -1 : 1;
                return { value: project === undefined ? (key as any as R) : project(key), done: false };
              }
              // Advance the deepest ancestor with another child to visit.
              let top = nodes.length - 1;
              while (top >= 0) {
                const next = positions[top] + (backward ? -1 : 1);
                const children = nodes[top].c!;
                if (next >= 0 && next < children.length) {
                  positions[top] = next;
                  nodes.length = top + 1;
                  positions.length = top + 1;
                  descend(children[next]);
                  break;
                }
                top--;
              }
              if (top < 0) return { value: undefined as any as R, done: true };
            }
          }
        };
      }
    };
  }

  /** Where the entry (order, key) is in a leaf, or -1 if it is not there. */
  private position(leaf: ISortedIndexNode, order: O, key: Key): number {
    const index = this.lowerBound(leaf, order, key);
    return index < leaf.o.length && this.compare(order, key, leaf, index) === 0 ? index : -1;
  }

  /** The leaf whose range holds (order, key). */
  private leafFor(root: ISortedIndexNode, order: O, key: Key): ISortedIndexNode {
    let node = root;
    while (node.c !== undefined) node = node.c[this.childIndex(node, order, key)];
    return node;
  }

  private compare(order: O, key: Key, node: ISortedIndexNode, index: number): number {
    return (this.compareOrders === undefined ? 0 : this.compareOrders(order, orderAt(node, index))) || this.compareKeys(key, node.k[index]);
  }

  /** The first leaf position whose entry is not less than (order, key). */
  private lowerBound(node: ISortedIndexNode, order: O, key: Key): number {
    let low = 0, high = node.o.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.compare(order, key, node, mid) > 0) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /** The child of an interior node whose range holds (order, key). */
  private childIndex(node: ISortedIndexNode, order: O, key: Key): number {
    let low = 0, high = node.o.length;
    // Favour in-order insertion: an entry past the last separator goes last.
    if (high > 0 && this.compare(order, key, node, high - 1) >= 0) return high;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.compare(order, key, node, mid) >= 0) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  /**
   * Restores minimum occupancy across a list of sibling nodes after a removal,
   * in place: joins an underfull node with a sibling (the left one, if any),
   * and splits the result evenly again if it is too wide.
   */
  private fixChildren(children: ISortedIndexNode[]): ISortedIndexNode[] {
    let i = 0;
    while (i < children.length && children.length > 1) {
      if (width(children[i]) >= this.min) {
        i++;
        continue;
      }
      const at = i > 0 ? i - 1 : 0;
      const first = children[at];
      const second = children[at + 1];
      // Their own children can be underfull too, or a lone child.
      const pair = this.join(first, second, first.c && this.fixChildren([...first.c, ...second.c!]));
      children.splice(at, 2, ...pair);
      i = pair.length === 1 ? at : at + 2;
    }
    return children;
  }

  /**
   * Two siblings joined into one node, or split evenly over two if that is
   * too wide. c holds the children of both, if they are interior nodes.
   */
  private join(first: ISortedIndexNode, second: ISortedIndexNode, c: ISortedIndexNode[]|undefined): ISortedIndexNode[] {
    if (c !== undefined) {
      const mid = c.length >> 1;
      return c.length <= this.max ? [makeInterior(c)] : [makeInterior(c.slice(0, mid)), makeInterior(c.slice(mid))];
    }
    const o = [...first.o, ...second.o];
    const k = [...first.k, ...second.k];
    const mid = o.length >> 1;
    return o.length <= this.max
      ? [makeNode(o, k)]
      : [makeNode(o.slice(0, mid), k.slice(0, mid)), makeNode(o.slice(mid), k.slice(mid))];
  }

  private insertInto(node: ISortedIndexNode, order: O, key: Key): ISortedIndexNode|Split {
    if (node.c === undefined) {
      const count = node.o.length;
      const index = count > 0 && this.compare(order, key, node, count - 1) > 0 ? count : this.lowerBound(node, order, key);
      const o = inserted(node.o, index, order);
      const k = inserted(node.k, index, key);
      if (o.length <= this.max) return makeNode(o, k);
      // Appending (or prepending) keeps the full side full, which packs
      // in-order (or reverse-order) insertion densely.
      const at = index === o.length - 1 ? index : index === 0 ? 1 : o.length >> 1;
      return {
        left: makeNode(o.slice(0, at), k.slice(0, at)),
        order: o[at],
        key: k[at],
        right: makeNode(o.slice(at), k.slice(at)),
      };
    }

    const index = this.childIndex(node, order, key);
    const result = this.insertInto(node.c[index], order, key);
    if (!isSplit(result)) {
      const c = [...node.c];
      c[index] = result;
      return makeNode(node.o as any[], node.k as Key[], c);
    }

    const c = inserted(node.c, index + 1, result.right);
    c[index] = result.left;
    const o = inserted(node.o, index, result.order);
    const k = inserted(node.k, index, result.key);
    if (c.length <= this.max) return makeNode(o, k, c);
    // Appending keeps the left side nearly full. The right side gets two
    // children, never one: a lone child has no sibling to borrow from or merge
    // with, so it could be left empty by removals.
    const at = index === c.length - 2 ? c.length - 2 : c.length >> 1;
    return {
      left: makeNode(o.slice(0, at - 1), k.slice(0, at - 1), c.slice(0, at)),
      order: o[at - 1],
      key: k[at - 1],
      right: makeNode(o.slice(at), k.slice(at), c.slice(at)),
    };
  }

  private removeFrom(node: ISortedIndexNode, order: O, key: Key): ISortedIndexNode|undefined {
    if (node.c === undefined) {
      const index = this.position(node, order, key);
      if (index < 0) return undefined;
      return makeNode(removed(node.o, index), removed(node.k, index));
    }

    const children = node.c;
    const index = this.childIndex(node, order, key);
    const child = this.removeFrom(children[index], order, key);
    if (child === undefined) return undefined;
    const c = [...children];
    c[index] = child;
    // Only a root being collapsed (see remove) has a single child.
    if (width(child) < this.min && c.length > 1) return this.refill(node, index, c);

    let o = node.o as any[];
    let k = node.k as Key[];
    // A separator is a copy of the first entry of the child after it. When that
    // entry goes, the child's new first entry replaces it, so the tree keeps no
    // removed order: one held by reference may be mutated once it is removed.
    if (index > 0 && this.compareKeys(k[index - 1], key) === 0) {
      const first = firstLeaf(child);
      o = [...o];
      k = [...k];
      o[index - 1] = first.o[0];
      k[index - 1] = first.k[0];
    }
    return makeNode(o, k, c);
  }

  /**
   * node with the given children, of which the one at index is underfull:
   * evens it out with a sibling, and updates the separator between the two.
   */
  private refill(node: ISortedIndexNode, index: number, children: ISortedIndexNode[]): ISortedIndexNode {
    const at = index > 0 ? index - 1 : 0;
    const first = children[at];
    const second = children[at + 1];
    const pair = this.join(first, second, first.c && [...first.c, ...second.c!]);
    children.splice(at, 2, ...pair);
    const o = [...node.o];
    const k = [...node.k];
    if (pair.length === 1) {
      o.splice(at, 1);
      k.splice(at, 1);
    } else {
      const leaf = firstLeaf(pair[1]);
      o[at] = leaf.o[0];
      k[at] = leaf.k[0];
    }
    return makeNode(o, k, children);
  }
}
