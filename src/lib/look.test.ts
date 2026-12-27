import { beforeEach, expect, test, vi } from "vitest";

import { offerAnswered, offerDue, switchLook } from "./look";

function storage(): Storage {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  } as Storage;
}
const reload = vi.fn();
let root: { dataset: { look?: string } };

beforeEach(() => {
  reload.mockClear();
  root = { dataset: {} };
  vi.stubGlobal("localStorage", storage());
  vi.stubGlobal("sessionStorage", storage());
  vi.stubGlobal("location", { reload });
  vi.stubGlobal("document", { documentElement: root });
});

test("the offer is due once, and never while a look is on", () => {
  expect(offerDue()).toBe(true);
  root.dataset.look = "e";
  expect(offerDue()).toBe(false);
  delete root.dataset.look;
  offerAnswered();
  expect(offerDue()).toBe(false);
});

test("switching back clears the tab's mark from /e as well as the choice", () => {
  sessionStorage.setItem("look", "e");
  localStorage.setItem("look", "e");
  switchLook("old");
  expect(sessionStorage.getItem("look")).toBeNull();
  expect(localStorage.getItem("look")).toBeNull();
  expect(offerDue()).toBe(false);
  expect(reload).toHaveBeenCalledOnce();
});

test("switching to the new version replaces a tab's mark from /a", () => {
  sessionStorage.setItem("look", "a");
  switchLook("new");
  expect(sessionStorage.getItem("look")).toBeNull();
  expect(localStorage.getItem("look")).toBe("e");
});

test("a browser that blocks site data is not asked, and can still switch the page", () => {
  const blocked = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); }, removeItem() { throw new Error("blocked"); } };
  vi.stubGlobal("localStorage", blocked);
  vi.stubGlobal("sessionStorage", blocked);
  expect(offerDue()).toBe(false);
  switchLook("new");
  expect(root.dataset.look).toBe("e");
  switchLook("old");
  expect(root.dataset.look).toBeUndefined();
});
