// Checks the "Shield SP" / "Shield Ablation" rows added to the CPR armor item sheet, with a tiny jQuery stand-in.
import assert from "node:assert/strict";
import { injectShieldSpFields } from "../scripts/sheet.js";

// Rows are <li>; each holds inputs with a name and/or data-sac-path.
function makeHtml(inputs) {
  const rows = inputs.map((i) => ({ inputs: [i], html: "" }));
  const wrap = (set) => ({
    length: set.length,
    closest: () => wrap(set.map((s) => ({ row: s.row }))),
    after: (markup) => {
      const idx = rows.indexOf(set[0].row);
      const parts = markup.split(/(?=<li )/).filter(Boolean);
      rows.splice(idx + 1, 0, ...parts.map((p) => ({ inputs: [{ name: null, path: /data-sac-path="([^"]+)"/.exec(p)?.[1], value: /value="([^"]*)"/.exec(p)?.[1], disabled: !/<input/.test(p) }], html: p })));
    },
    change: (fn) => { for (const s of set) for (const i of s.inputs ?? s.row.inputs) i.onChange = fn; },
  });
  return {
    rows,
    find: (sel) => {
      const m = /input\[name="([^"]+)"\]/.exec(sel);
      if (m) return wrap(rows.flatMap((row) => row.inputs.filter((i) => i.name === m[1]).map(() => ({ row }))));
      const cls = sel.replace(".", "");
      return wrap(rows.filter((r) => r.html.includes(cls)).map((row) => ({ row, inputs: row.inputs })));
    },
    all: () => rows.flatMap((r) => r.inputs),
  };
}
const setPath = (obj, p, v) => { const ks = p.split("."); let o = obj; ks.slice(0, -1).forEach((k) => { o = o[k] ??= {}; }); o[ks.at(-1)] = v; };
function armorItem({ isShield = true, body = 7, abl = 0 } = {}) {
  const updates = [];
  const it = { type: "armor", name: "Riot Shield", system: { isShield, bodyLocation: { sp: body, ablation: abl }, headLocation: { sp: 7, ablation: 0 } }, updates,
    update: async (d) => { updates.push(d); for (const [k, v] of Object.entries(d)) setPath(it, k, v); } };
  return it;
}
const base = () => [{ name: "system.shieldHitPoints.max" }, { name: "system.shieldHitPoints.value" }];
let n = 0;
const check = (c, m) => { assert.ok(c, m); n += 1; };

// shield: rows added under CPR's shield HP rows, showing stored body SP and ablation
let item = armorItem({ body: 9, abl: 2 }); let html = makeHtml(base());
check(injectShieldSpFields({ item, isEditable: true }, html), "rows added for a shield");
const names = html.rows.map((r) => r.inputs[0].name ?? r.inputs[0].path);
check(names[2] === "system.bodyLocation.sp" && names[3] === "system.bodyLocation.ablation", "Shield SP then Shield Ablation after shield HP");
check(html.rows[2].inputs[0].value === "9" && html.rows[3].inputs[0].value === "2", "shows stored values");
check(/Shield SP/.test(html.rows[2].html) && /Shield Ablation/.test(html.rows[3].html), "labels");
check(!/name=/.test(html.rows[2].html), "no name attribute: the sheet's form submit ignores them");
// re-render: no duplicates
injectShieldSpFields({ item, isEditable: true }, html);
check(html.all().filter((i) => i.path === "system.bodyLocation.sp").length === 1, "no duplicate rows on re-render");
// editing saves through item.update and survives re-render
const spInput = html.all().find((i) => i.path === "system.bodyLocation.sp");
await spInput.onChange({ currentTarget: { value: "11", dataset: { sacPath: "system.bodyLocation.sp" } } });
check(item.updates.length === 1 && item.updates[0]["system.bodyLocation.sp"] === 11 && item.system.bodyLocation.sp === 11, "SP saved with item.update");
const ablInput = html.all().find((i) => i.path === "system.bodyLocation.ablation");
await ablInput.onChange({ currentTarget: { value: "-3", dataset: { sacPath: "system.bodyLocation.ablation" } } });
check(item.system.bodyLocation.ablation === 0, "ablation clamped to >= 0");
html = makeHtml(base());
injectShieldSpFields({ item, isEditable: true }, html);
check(html.rows[2].inputs[0].value === "11", "re-render shows the saved value");
// not a shield: nothing
item = armorItem({ isShield: false }); html = makeHtml([{ name: "system.bodyLocation.sp" }]);
check(injectShieldSpFields({ item, isEditable: true }, html) === false && html.rows.length === 1, "non-shield armor untouched");
// non-armor sheet: nothing
check(injectShieldSpFields({ item: { type: "weapon", system: { isShield: true } } }, makeHtml(base())) === false, "non-armor untouched");
// read-only sheet: values shown as text, no inputs
item = armorItem({ body: 4 }); html = makeHtml(base());
injectShieldSpFields({ item, isEditable: false }, html);
check(!/<input/.test(html.rows[2].html) && />4</.test(html.rows[2].html), "read-only shows text");
console.log(`sheet: ${n}/${n} passed`);
