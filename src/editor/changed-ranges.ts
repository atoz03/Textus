import type { Node as ProseNode } from "@milkdown/kit/prose/model";
import type { Transaction } from "@milkdown/kit/prose/state";
import { AttrStep } from "@milkdown/kit/prose/transform";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";

/** The ranges of the transaction's new document that its steps wrote,
 *  each mapped through the steps after it. An attribute step (a code
 *  block's language) maps nothing, so its node counts. */
export function changedRanges(tr: Transaction): [number, number][] {
  const ranges: [number, number][] = [];
  tr.mapping.maps.forEach((map, i) => {
    const after = tr.mapping.slice(i + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) =>
      ranges.push([after.map(newStart, -1), after.map(newEnd, 1)]),
    );
    const step = tr.steps[i];
    if (step instanceof AttrStep)
      ranges.push([after.map(step.pos, 1), after.map(step.pos + 1, -1)]);
  });
  return ranges;
}

/** The ranges `trs` (an appendTransaction's, or those of them in `only`)
 *  wrote, in the last one's document. */
export function changedRangesOf(
  trs: readonly Transaction[],
  only: readonly Transaction[] = trs,
): [number, number][] {
  const ranges: [number, number][] = [];
  const size = trs.length ? trs[trs.length - 1].doc.content.size : 0;
  trs.forEach((tr, t) => {
    if (!only.includes(tr)) return;
    for (let [from, to] of changedRanges(tr)) {
      for (const later of trs.slice(t + 1)) {
        from = later.mapping.map(from, -1);
        to = later.mapping.map(to, 1);
      }
      ranges.push([Math.min(from, size), Math.min(to, size)]);
    }
  });
  return ranges;
}

/** The top-level blocks of `doc` that the ranges touch (or end beside),
 *  as [from, to], in document order and each once. */
export function touchedBlocks(
  doc: ProseNode,
  ranges: readonly (readonly [number, number])[],
): [number, number][] {
  const size = doc.content.size;
  const blocks = new Map<number, number>();
  for (const [from, to] of ranges)
    doc.nodesBetween(
      Math.max(0, Math.min(from, to) - 1),
      Math.min(size, Math.max(from, to) + 1),
      (node, pos) => {
        blocks.set(pos, pos + node.nodeSize);
        return false;
      },
    );
  return [...blocks].sort((a, b) => a[0] - b[0]);
}

/** Whether the blocks `tr` touched hold a node that `match`es, before or
 *  after it: an edit elsewhere leaves such nodes' decorations as mapped. */
export function touchesNode(
  tr: Transaction,
  match: (node: ProseNode) => boolean,
): boolean {
  const after = changedRanges(tr);
  const back = tr.mapping.invert();
  const before = after.map(
    ([from, to]) => [back.map(from, -1), back.map(to, 1)] as const,
  );
  const holds = (
    doc: ProseNode,
    ranges: readonly (readonly [number, number])[],
  ) =>
    touchedBlocks(doc, ranges).some(([from, to]) => {
      let found = false;
      doc.nodesBetween(from, to, (node) => {
        if (found || match(node)) found = true;
        return !found && !node.isTextblock;
      });
      return found;
    });
  return holds(tr.doc, after) || holds(tr.before, before);
}

/** Whether `deco` is one of those drawn for the node at [from, to]: they
 *  lie inside it, but a widget at its very start is the node before's (a
 *  node's widget sits at its end, side -1 or 1). One the node's split
 *  stretched over the next node counts too: no node drew it. */
function drawnFor(deco: Decoration, from: number, to: number): boolean {
  return (
    deco.to > from && (deco.from < to || (deco.from === to && deco.to === to))
  );
}

/** What ProseMirror's view and DecorationSet.remove compare decorations
 *  by, not in its typings: place, kind, attributes, and a widget's key. */
type Comparable = Decoration & { eq(other: Decoration): boolean };

const byPlace = (a: Decoration, b: Decoration) =>
  a.from - b.from || a.to - b.to;

/** Whether decorations `was` and `now`, all at one place, are the same. */
function sameAt(was: Decoration[], now: Decoration[]): boolean {
  if (was.length !== now.length) return false;
  const left = [...was];
  return now.every((deco) => {
    const at = left.findIndex((old) => (old as Comparable).eq(deco));
    if (at < 0) return false;
    left.splice(at, 1);
    return true;
  });
}

/** Past this many taken out, building the set again may cost less. */
const FEW_SWAPS = 32;

/**
 * `set` with what it holds in `blocks` replaced by `fresh`, which lies in
 * them. A block drawn again is mostly drawn as before, and
 * DecorationSet.remove scans all of a node's decorations for each one it
 * takes out: removing a long code block's thousands of tokens on every
 * keystroke took seconds. So a place whose decorations come out the same
 * keeps them, and past what that saves, the set is built again.
 */
export function redrawIn(
  set: DecorationSet,
  doc: ProseNode,
  blocks: readonly [number, number][],
  fresh: Decoration[],
): DecorationSet {
  const stale: Decoration[] = [];
  for (const [from, to] of blocks)
    for (const deco of set.find(from, to))
      if (drawnFor(deco, from, to)) stale.push(deco);
  stale.sort(byPlace);
  fresh.sort(byPlace);
  const remove: Decoration[] = [];
  const add: Decoration[] = [];
  for (let i = 0, j = 0; i < stale.length || j < fresh.length;) {
    const place =
      j === fresh.length ||
      (i < stale.length && byPlace(stale[i], fresh[j]) <= 0)
        ? stale[i]
        : fresh[j];
    const was: Decoration[] = [];
    const now: Decoration[] = [];
    while (i < stale.length && byPlace(stale[i], place) === 0)
      was.push(stale[i++]);
    while (j < fresh.length && byPlace(fresh[j], place) === 0)
      now.push(fresh[j++]);
    if (sameAt(was, now)) continue;
    for (const deco of was) remove.push(deco);
    for (const deco of now) add.push(deco);
  }
  if (remove.length > FEW_SWAPS) {
    // Taking each out scans its node's list, about `stale` long; building
    // anew sorts the whole set once.
    const all = set.find();
    if (remove.length * stale.length > all.length * Math.log2(all.length))
      return DecorationSet.create(
        doc,
        all
          .filter((deco) => !blocks.some(([f, t]) => drawnFor(deco, f, t)))
          .concat(fresh),
      );
  }
  return set.remove(remove).add(doc, add);
}

/**
 * `set`, with what it holds in each of `blocks` (top-level blocks, as
 * touchedBlocks gives them) drawn again: every node in them `match`es,
 * through `decorate`, which has to draw inside the node.
 */
export function redrawBlocks(
  set: DecorationSet,
  doc: ProseNode,
  blocks: readonly [number, number][],
  match: (node: ProseNode) => boolean,
  decorate: (node: ProseNode, pos: number) => Decoration[],
): DecorationSet {
  if (blocks.length === 0) return set;
  const fresh: Decoration[] = [];
  for (const [from, to] of blocks)
    doc.nodesBetween(from, to, (node, pos) => {
      if (!match(node)) return true;
      for (const deco of decorate(node, pos)) fresh.push(deco);
      return false;
    });
  return redrawIn(set, doc, blocks, fresh);
}

/**
 * Keeps per-node decorations in step with an edit for the cost of what it
 * touched. Whole top-level blocks are redrawn, so a code block turned into a
 * paragraph drops its token decorations.
 */
export function redecorateChanged(
  set: DecorationSet,
  tr: Transaction,
  match: (node: ProseNode) => boolean,
  decorate: (node: ProseNode, pos: number) => Decoration[],
): DecorationSet {
  if (!tr.docChanged) return set;
  return redrawBlocks(
    set.map(tr.mapping, tr.doc),
    tr.doc,
    touchedBlocks(tr.doc, changedRanges(tr)),
    match,
    decorate,
  );
}

/** Every node `match`es in `doc`, drawn with `decorate`. */
export function decorateAll(
  doc: ProseNode,
  match: (node: ProseNode) => boolean,
  decorate: (node: ProseNode, pos: number) => Decoration[],
): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (!match(node)) return true;
    // Not push(...): a long block's tokens can outnumber the arguments a
    // call takes.
    for (const deco of decorate(node, pos)) decorations.push(deco);
    return false;
  });
  return DecorationSet.create(doc, decorations);
}
