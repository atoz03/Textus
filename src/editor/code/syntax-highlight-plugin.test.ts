// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { TextSelection } from "@milkdown/kit/prose/state";
import { closeViews, openView } from "../editor-view-kit";
import { MAX_COLOURED_CHARS } from "./syntax-highlight-plugin";

afterEach(closeViews);

const tokens = (dom: HTMLElement) => dom.querySelectorAll("code .token").length;

const LINE = 'const value = compute(1, "s"); // note\n';
/** A js fence whose code is `lines` LINEs long. */
const fence = (lines: number) => "```js\n" + LINE.repeat(lines) + "```";
const longest = Math.floor(MAX_COLOURED_CHARS / LINE.length);

it("colours a long code block, but leaves one too long to colour plain", async () => {
  const coloured = await openView(fence(longest));
  expect(tokens(coloured.view.dom)).toBeGreaterThan(longest * 5);
  const plain = await openView(fence(longest + 1));
  expect(tokens(plain.view.dom)).toBe(0);
  expect(plain.view.dom.querySelector("code")?.textContent).toBe(
    LINE.repeat(longest + 1).slice(0, -1),
  );
});

it("drops a block's colours once typing makes it too long, and colours it again once it is short enough", async () => {
  const { view } = await openView(fence(longest));
  const end = view.state.doc.firstChild!.nodeSize - 1;
  const at = TextSelection.create(view.state.doc, end);
  view.dispatch(view.state.tr.setSelection(at).insertText(LINE));
  expect(tokens(view.dom)).toBe(0);
  view.dispatch(view.state.tr.delete(end, end + LINE.length));
  expect(tokens(view.dom)).toBeGreaterThan(longest * 5);
});
