import assert from "node:assert/strict";
import test from "node:test";
import { assertEqual } from "../../scripts/seed-demo-catalog.mjs";

test("seed comparison ignores object key order but detects changed manifest values", () => {
  const expected = [{
    source_manifest: {
      products: "products-hash",
      recipes: "recipes-hash",
    },
  }];
  const reordered = [{
    source_manifest: {
      recipes: "recipes-hash",
      products: "products-hash",
    },
  }];

  assert.doesNotThrow(() => assertEqual(reordered, expected, "Demo price set"));
  assert.throws(
    () => assertEqual([{
      source_manifest: {
        recipes: "different-hash",
        products: "products-hash",
      },
    }], expected, "Demo price set"),
    /Demo price set does not match the immutable demo catalog/
  );
});
