// Checks main.js's Heavy Metalgear first-crit reset on repair, with Foundry stubbed.
import assert from "node:assert/strict";
const hooks = {};
globalThis.Hooks = { on: (n, f) => { hooks[n] = f; }, once: (n, f) => { hooks[`once:${n}`] = f; } };
globalThis.game = { system: { id: "cyberpunk-red-core" } };
const expand = (o) => { const r = {}; for (const [k, v] of Object.entries(o)) { const ks = k.split("."); let c = r; ks.slice(0, -1).forEach((x) => { c = c[x] ??= {}; }); c[ks.at(-1)] = v; } return r; };
const merge = (a, b) => { for (const [k, v] of Object.entries(b)) { if (v && typeof v === "object" && !Array.isArray(v)) { a[k] ??= {}; merge(a[k], v); } else a[k] = v; } return a; };
globalThis.foundry = { utils: { expandObject: expand, mergeObject: merge } };
await import("../scripts/main.js");

let n = 0;
const check = (cond, msg) => { assert.ok(cond, msg); n += 1; };

check(typeof hooks.renderFormApplication === "function", "shield toggle render hook registered");
check(typeof hooks.renderItemSheet === "function", "shield SP sheet hook registered");
check(!hooks.preCreateItem, "no price hook on create");

const hm = { name: "Heavy Metalgear", type: "armor", _source: { system: { headLocation: { ablation: 0 }, bodyLocation: { ablation: 3 } } },
  getFlag: (s, k) => (k === "firstCritUsed" ? true : undefined) };
let changes = { system: { headLocation: { ablation: 0 } } }; hooks.preUpdateItem(hm, changes);
check(!changes.flags, "head-only repair step leaves flag (body still ablated)");
changes = { system: { bodyLocation: { ablation: 0 } } }; hooks.preUpdateItem(hm, changes);
check(changes.flags?.["sanctum-armor-changes"]?.firstCritUsed === false, "repair resets first crit");
const mg = { ...hm, name: "Metalgear® (Body)" }; changes = { system: { bodyLocation: { ablation: 0 } } }; hooks.preUpdateItem(mg, changes);
check(!changes.flags, "other armor ignored");
console.log(`hooks: ${n}/${n} passed`);
