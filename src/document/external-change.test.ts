// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import {
  takeDiskText,
  useExternalChangeReload,
} from "./useExternalChangeReload";
import { makeBlankTab, statMtime, type DocTab } from "./doc-tabs";
import { onPluginEvent } from "../plugins/app-bridge";
import { FILE_WRITTEN_EVENT } from "../utils/events";
import {
  resetWindowModelForTests,
  startWindowTabs,
} from "../engine/layout/store";

vi.mock("./doc-tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./doc-tabs")>()),
  statMtime: vi.fn(async () => 5),
  readDocText: vi.fn(async () => "# Rain\n"),
}));

it("tells plugins what an open file held and holds after a change elsewhere", () => {
  const tab: DocTab = {
    ...makeBlankTab(),
    path: "/work/rain.md",
    content: "# Rain\n",
    savedContent: "# Rain\n",
  };
  const heard: unknown[] = [];
  const stop = onPluginEvent("fileChangeOnDisk", (e) => heard.push(e));
  const patches: Partial<DocTab>[] = [];
  takeDiskText(
    tab,
    "# Flood\n",
    99,
    () => [tab],
    (_id, patch) => patches.push(patch),
  );
  stop();
  expect(heard).toEqual([
    { path: "/work/rain.md", before: "# Rain\n", after: "# Flood\n" },
  ]);
  expect(patches[0]).toMatchObject({ content: "# Flood\n", diskMtime: 99 });
});

it("reads a file's time without pulling in the editor's unreported edit, until the file changed", async () => {
  resetWindowModelForTests();
  const tab: DocTab = {
    ...makeBlankTab(),
    path: "/work/rain.md",
    content: "# Rain\n",
    savedContent: "# Rain\n",
    diskMtime: 5,
  };
  startWindowTabs([tab], makeBlankTab);
  // Pulling in an edit reports it, which takes a moment in a long block.
  const liveTabs = vi.fn(() => [tab]);
  const updateTab = vi.fn();
  const { unmount } = renderHook(() =>
    useExternalChangeReload(liveTabs, updateTab),
  );
  window.dispatchEvent(new CustomEvent(FILE_WRITTEN_EVENT));
  await vi.waitFor(() => expect(statMtime).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve));
  expect(liveTabs).not.toHaveBeenCalled();
  vi.mocked(statMtime).mockResolvedValue(6);
  window.dispatchEvent(new CustomEvent(FILE_WRITTEN_EVENT));
  // Changed on disk: whether the tab was edited is asked of the editor.
  await vi.waitFor(() =>
    expect(updateTab).toHaveBeenCalledWith(tab.id, { diskMtime: 6 }),
  );
  expect(liveTabs).toHaveBeenCalled();
  unmount();
  resetWindowModelForTests();
});
