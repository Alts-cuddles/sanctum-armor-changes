// Loads jsdom for the V13 (HTMLElement) tests. Not a module dependency: install it anywhere and point
// JSDOM_NODE_MODULES at that node_modules folder, or have it resolvable from this repo.
import { createRequire } from "node:module";
import path from "node:path";
export function loadJSDOM() {
  const bases = [import.meta.url];
  if (process.env.JSDOM_NODE_MODULES) bases.unshift(path.join(process.env.JSDOM_NODE_MODULES, "noop.js"));
  for (const b of bases) {
    try { return createRequire(b)("jsdom").JSDOM; } catch (e) { /* try next */ }
  }
  return null;
}
