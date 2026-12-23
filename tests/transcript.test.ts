import assert from "node:assert/strict";
import test from "node:test";

import { splitIntoParagraphs } from "../src/lib/transcript";

test("preserves decimal values and the unfinished tail", () => {
  assert.deepEqual(splitIntoParagraphs("It costs 3.50 today. Next"), [
    "It costs 3.50 today. Next",
  ]);
});

test("preserves a URL and repeated punctuation across paragraph breaks", () => {
  assert.deepEqual(splitIntoParagraphs("Visit example.org now! Ready?! Yes. We are"), [
    "Visit example.org now! Ready?!",
    "Yes. We are",
  ]);
});

test("retains the current grouping while a new sentence is in progress", () => {
  assert.deepEqual(splitIntoParagraphs("One. Two! Still talking"), [
    "One. Two! Still talking",
  ]);
  assert.deepEqual(splitIntoParagraphs("One. Two! Three?"), ["One. Two!", "Three?"]);
  assert.deepEqual(splitIntoParagraphs("Waiting for more"), ["Waiting for more"]);
});
