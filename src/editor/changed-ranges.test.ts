import { afterEach, describe, expect, it, vi } from "vitest";
import { Schema, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { EditorState, type Transaction } from "@milkdown/kit/prose/state";
import { Decoration, DecorationSet } from "@milkdown/kit/prose/view";
import {
  changedRangesOf,
  decorateAll,
  redecorateChanged,
  touchesNode,
} from "./changed-ranges";

const schema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: { content: "text*", group: "block" },
    code_block: {
      content: "text*",
      group: "block",
      code: true,
      attrs: { language: { default: "" } },
    },
    text: {},
  },
});

const isCode = (node: ProseNode) => node.type.name === "code_block";
const mark = (node: ProseNode, pos: number) => [
  Decoration.node(pos, pos + node.nodeSize, { class: "x" }),
];

const ranges = (set: DecorationSet) => set.find().map((d) => [d.from, d.to]);

function start() {
  const doc = schema.node("doc", null, [
    schema.node("paragraph", null, [schema.text("one")]),
    schema.node("code_block", null, [schema.text("a\nb")]),
    schema.node("paragraph", null, [schema.text("two")]),
  ]);
  const state = EditorState.create({ doc });
  return { state, set: decorateAll(doc, isCode, mark) };
}

describe("redecorateChanged", () => {
  it("draws the same as drawing everything, after each kind of edit", () => {
    let { state, set } = start();
    const step = (tr: ReturnType<typeof state.tr.insertText>) => {
      set = redecorateChanged(set, tr, isCode, mark);
      state = state.apply(tr);
      expect(ranges(set)).toEqual(ranges(decorateAll(state.doc, isCode, mark)));
    };
    // Typing above a block moves it; typing inside it keeps it.
    step(state.tr.insertText("zz", 1));
    step(state.tr.insertText("\nc", 10));
    // A new block, and a block replaced by a paragraph.
    step(
      state.tr.insert(
        state.doc.content.size,
        schema.node("code_block", null, [schema.text("new")]),
      ),
    );
    const firstBlock = state.doc.child(0).nodeSize;
    step(
      state.tr.setBlockType(
        firstBlock + 1,
        firstBlock + 1,
        schema.nodes.paragraph,
      ),
    );
    expect(ranges(set)).toHaveLength(1);
  });

  it("draws a block again when only an attribute of it changes", () => {
    const { state, set } = start();
    const at = state.doc.child(0).nodeSize;
    let drawn = 0;
    redecorateChanged(
      set,
      state.tr.setNodeAttribute(at, "language", "json"),
      isCode,
      (node, pos) => {
        drawn++;
        return mark(node, pos);
      },
    );
    expect(drawn).toBe(1);
  });

  it("draws nothing again for an edit away from every block", () => {
    const { state, set } = start();
    let drawn = 0;
    const next = redecorateChanged(
      set,
      state.tr.insertText("!", state.doc.content.size - 1),
      isCode,
      (node, pos) => {
        drawn++;
        return mark(node, pos);
      },
    );
    expect(drawn).toBe(0);
    expect(ranges(next)).toEqual(ranges(set));
  });
});

describe("redecorateChanged, blocks side by side", () => {
  const two = () => {
    const doc = schema.node("doc", null, [
      schema.node("code_block", null, [schema.text("a")]),
      schema.node("code_block", null, [schema.text("b")]),
    ]);
    return {
      state: EditorState.create({ doc }),
      set: decorateAll(doc, isCode, mark),
    };
  };

  it("keeps the next block's decoration when one block is edited", () => {
    const { state, set } = two();
    const tr = state.tr.insertText("!", 2);
    expect(ranges(redecorateChanged(set, tr, isCode, mark))).toEqual([
      [0, 4],
      [4, 7],
    ]);
  });

  it("drops a word's decoration that splitting its block stretched over both halves", () => {
    const doc = schema.node("doc", null, [
      schema.node("code_block", null, [schema.text("ab cd")]),
    ]);
    const words = (node: ProseNode, pos: number) =>
      [...node.textContent.matchAll(/\S+/g)].map((word) =>
        Decoration.inline(
          pos + 1 + word.index,
          pos + 1 + word.index + word[0].length,
          { class: "word" },
        ),
      );
    const tr = EditorState.create({ doc }).tr.split(2);
    const set = redecorateChanged(
      decorateAll(doc, isCode, words),
      tr,
      isCode,
      words,
    );
    expect(ranges(set)).toEqual(ranges(decorateAll(tr.doc, isCode, words)));
  });

  it("drops what a block drew inside it once it no longer matches", () => {
    const { state } = two();
    const tokens = (node: ProseNode, pos: number) => [
      Decoration.inline(pos + 1, pos + node.nodeSize - 1, { class: "t" }),
    ];
    const set = decorateAll(state.doc, isCode, tokens);
    const tr = state.tr.setBlockType(1, 1, schema.nodes.paragraph);
    expect(ranges(redecorateChanged(set, tr, isCode, tokens))).toEqual([
      [4, 5],
    ]);
  });
});

describe("redecorateChanged, a long block", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // A token a character, as a highlighter colours code; between quotes
  // they are a string's, so a quote typed recolours the rest of the block.
  const tokens = (node: ProseNode, pos: number) => {
    const out: Decoration[] = [];
    let quoted = false;
    const text = node.textContent;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '"') quoted = !quoted;
      const kind = quoted ? "string" : text[i] === " " ? "space" : "word";
      out.push(
        Decoration.inline(pos + 1 + i, pos + 2 + i, { class: kind }, { kind }),
      );
    }
    return out;
  };
  const drawn = (set: DecorationSet) =>
    set.find().map((d) => `${d.from}-${d.to} ${d.spec.kind}`);

  /** How many decorations an edit took out of the set one by one and put
   *  in: ProseMirror scans all of a node's for each one taken out. */
  function swapped(set: DecorationSet, tr: Transaction) {
    const remove = vi.spyOn(DecorationSet.prototype, "remove");
    const add = vi.spyOn(DecorationSet.prototype, "add");
    const next = redecorateChanged(set, tr, isCode, tokens);
    const count = (calls: unknown[][], arg: number) =>
      calls.reduce((n, call) => n + (call[arg] as unknown[]).length, 0);
    const moved = count(remove.mock.calls, 0) + count(add.mock.calls, 1);
    vi.restoreAllMocks();
    return { next, moved };
  }

  const long = () => {
    const doc = schema.node("doc", null, [
      schema.node("paragraph", null, [schema.text("intro")]),
      schema.node("code_block", null, [schema.text("ab cd ".repeat(4000))]),
      schema.node("paragraph", null, [schema.text("outro")]),
    ]);
    return {
      state: EditorState.create({ doc }),
      set: decorateAll(doc, isCode, tokens),
    };
  };

  it("swaps only the tokens a keystroke changed, not the block's thousands", () => {
    const { state, set } = long();
    const tr = state.tr.insertText("x", 12_000);
    const { next, moved } = swapped(set, tr);
    expect(drawn(next)).toEqual(drawn(decorateAll(tr.doc, isCode, tokens)));
    expect(moved).toBeLessThan(10);
  });

  it("draws a block a quote recoloured as drawing everything does, without taking its tokens out one by one", () => {
    const { state, set } = long();
    const tr = state.tr.insertText('"', 12_000);
    const { next, moved } = swapped(set, tr);
    expect(drawn(next)).toEqual(drawn(decorateAll(tr.doc, isCode, tokens)));
    expect(moved).toBeLessThan(1000);
  });
});

describe("redecorateChanged, random edits", () => {
  // Every kind a drawing makes: a node decoration on the block, inline
  // ones per word and per character (overlapping, some twice over), and
  // keyed widgets at the block's end and just after it.
  const drawing = (node: ProseNode, pos: number) => {
    const out: Decoration[] = [
      Decoration.node(pos, pos + node.nodeSize, { class: "b" }, { kind: "b" }),
      Decoration.widget(pos + node.nodeSize - 1, () => document.body, {
        key: `end${node.textContent.length}`,
        kind: `end${node.textContent.length}`,
      }),
      Decoration.widget(pos + node.nodeSize, () => document.body, {
        key: "after",
        kind: "after",
      }),
    ];
    const text = node.textContent;
    for (const word of text.matchAll(/\S+/g))
      out.push(
        Decoration.inline(
          pos + 1 + word.index,
          pos + 1 + word.index + word[0].length,
          { class: word[0][0] },
          { kind: `w${word[0][0]}` },
        ),
      );
    for (let i = 0; i < text.length; i++)
      if (text[i] === "a" || text[i] === "b")
        for (let twice = 0; twice < (text[i] === "a" ? 2 : 1); twice++)
          out.push(
            Decoration.inline(
              pos + 1 + i,
              pos + 2 + i,
              { class: text[i] },
              { kind: text[i] },
            ),
          );
    return out;
  };
  const drawn = (set: DecorationSet) =>
    set
      .find()
      .map((d) => `${d.from}-${d.to} ${d.spec.kind}`)
      .sort();

  it("keeps the set as drawing everything would, edit after edit", () => {
    let seed = 7;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return Math.floor((seed / 2 ** 31) * n);
    };
    const words = ["a", "ab", "b a", "xy", " ", "ba ab", "\n"];
    let state = EditorState.create({
      doc: schema.node(
        "doc",
        null,
        Array.from({ length: 6 }, (_, i) =>
          schema.node(i % 2 ? "code_block" : "paragraph", null, [
            schema.text(`ab ba x${i} aab`),
          ]),
        ),
      ),
    });
    let set = decorateAll(state.doc, isCode, drawing);
    for (let step = 0; step < 300; step++) {
      const size = state.doc.content.size;
      const at = 1 + rand(size - 1);
      const $at = state.doc.resolve(at);
      let tr: Transaction;
      const kind = rand(4);
      if (kind === 0 && $at.parent.isTextblock)
        tr = state.tr.insertText(words[rand(words.length)], at);
      else if (kind === 1 && $at.parent.isTextblock) {
        const end = Math.min($at.end(), at + 1 + rand(4));
        tr = state.tr.delete(at, end);
      } else if (kind === 2 && $at.parent.isTextblock)
        tr = state.tr.setBlockType(
          at,
          at,
          $at.parent.type === schema.nodes.code_block
            ? schema.nodes.paragraph
            : schema.nodes.code_block,
        );
      else if ($at.parent.isTextblock && $at.depth === 1)
        tr = state.tr.split(at);
      else continue;
      set = redecorateChanged(set, tr, isCode, drawing);
      state = state.apply(tr);
      expect(drawn(set)).toEqual(
        drawn(decorateAll(state.doc, isCode, drawing)),
      );
    }
  });
});

describe("touchesNode", () => {
  it("tells an edit in or beside a code block, or one that removes it, from one elsewhere", () => {
    const { state } = start();
    const doc = state.doc;
    const codeAt = doc.child(0).nodeSize;
    const lastAt = codeAt + doc.child(1).nodeSize;
    const far = schema.node("doc", null, [
      ...[0, 1, 2].map((i) => doc.child(i)),
      schema.node("paragraph", null, [schema.text("three")]),
      schema.node("paragraph", null, [schema.text("four")]),
    ]);
    const farState = EditorState.create({ doc: far });
    const typeIn = (s: EditorState, pos: number) => s.tr.insertText("z", pos);
    // Typing in the last paragraph, two blocks after the code.
    const farAt = far.content.size - 2;
    expect(touchesNode(typeIn(farState, farAt), isCode)).toBe(false);
    expect(touchesNode(typeIn(state, codeAt + 2), isCode)).toBe(true);
    expect(touchesNode(state.tr.delete(codeAt, lastAt), isCode)).toBe(true);
    expect(
      touchesNode(state.tr.setNodeAttribute(codeAt, "language", "x"), isCode),
    ).toBe(true);
  });
});

describe("changedRangesOf", () => {
  it("maps each transaction's writes into the last document, only those asked", () => {
    const { state } = start();
    const first = state.tr.insertText("AB", 1);
    const second = EditorState.create({ doc: first.doc }).tr.insertText("Z", 1);
    // "AB" at 1, then "Z" before it: the first range grows over both.
    expect(changedRangesOf([first, second])).toEqual([
      [1, 4],
      [1, 2],
    ]);
    expect(changedRangesOf([first, second], [first])).toEqual([[1, 4]]);
  });
});
