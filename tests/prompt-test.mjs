// Checks the "Has a shield" toggle added to CPR's damage application prompt, with a tiny jQuery stand-in.
import assert from "node:assert/strict";
import { injectShieldToggle } from "../scripts/prompt.js";

// A prompt is a list of <li> rows, each holding named inputs.
function makeHtml(names) {
  const rows = names.map((n) => ({ names: [n], html: null }));
  const wrap = (set) => ({
    length: set.length,
    closest: () => wrap(set.map((s) => s.row)),
    after: (markup) => { const idx = rows.indexOf(set[0]); rows.splice(idx + 1, 0, { names: [/name="([^"]+)"/.exec(markup)[1]], html: markup }); },
  });
  return {
    rows,
    find: (sel) => {
      const m = /input\[name="([^"]+)"\]/.exec(sel);
      return wrap(rows.filter((r) => r.names.includes(m[1])).map((row) => ({ row })));
    },
  };
}
const promptApp = () => ({ options: { template: "systems/cyberpunk-red-core/templates/dialog/cpr-damage-application-prompt.hbs" }, object: { useShield: true } });
let n = 0;
const check = (c, m) => { assert.ok(c, m); n += 1; };

// opens with the toggle OFF, placed right under CPR's shield row
let app = promptApp(); let html = makeHtml(["useShield", "damageReductionRole", "damageReductionAE"]);
check(injectShieldToggle(app, html), "toggle added to the damage prompt");
check(app.object.hasShield === false, "starts off");
check(html.rows[1].names[0] === "hasShield" && !/checked/.test(html.rows[1].html), "row after useShield, unchecked");
// re-render (CPR re-renders on every change): no duplicate, keeps the GM's choice
app.object.hasShield = true; html = makeHtml(["useShield", "hasShield"]);
check(injectShieldToggle(app, html) && html.rows.filter((r) => r.names[0] === "hasShield").length === 1, "no duplicate on re-render");
html = makeHtml(["useShield", "damageReductionRole"]);
injectShieldToggle(app, html);
check(app.object.hasShield === true && /checked/.test(html.rows[1].html), "re-render keeps the choice");
// the next prompt (next target; CPR reuses the same data object) starts off again
const shared = app.object; const app2 = promptApp(); app2.object = shared;
injectShieldToggle(app2, makeHtml(["useShield"]));
check(shared.hasShield === false, "next target's prompt starts off again");
// other dialogs are left alone
const other = { options: { template: "systems/cyberpunk-red-core/templates/dialog/cpr-default-prompt.hbs" }, object: {} };
check(injectShieldToggle(other, makeHtml(["useShield"])) === false && !("hasShield" in other.object), "other dialogs untouched");
console.log(`prompt: ${n}/${n} passed`);
