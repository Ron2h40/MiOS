import { describe, expect, it } from "vitest";
import { keyboardOpen } from "../KeyboardInset";

describe("telling when the phone keyboard is open", () => {
  it("open when the visible area is well short of the tallest it's been, whatever the window says", () => {
    // 844 px tall before typing; the keyboard leaves 500 px (the window may shrink too or not).
    expect(keyboardOpen(500, 844, 1)).toBe(true);
  });

  it("not open for Safari's toolbar showing or hiding", () => {
    expect(keyboardOpen(770, 844, 1)).toBe(false);
  });

  it("not open while pinch-zoomed", () => {
    expect(keyboardOpen(300, 844, 2)).toBe(false);
  });
});
