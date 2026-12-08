// Sanctum Armor Changes - adds the "Has a shield" toggle to CPR's damage application prompt.
// Pure DOM/jQuery logic, no Foundry globals, so it can be tested in Node.

const PROMPT_TEMPLATE = "cpr-damage-application-prompt.hbs";
const seen = new WeakSet();

/**
 * Called from the render hook of a CPR dialog. For CPR's damage application prompt, inserts a
 * "Has a shield" checkbox (name="hasShield") under CPR's own shield row. CPR's dialog merges every named
 * form field into its data object, which CPR passes to _applyDamage as formData.
 * The toggle starts OFF every time a prompt opens, including each target of a multi-target apply.
 * @returns {boolean} true when the toggle is in the prompt
 */
export function injectShieldToggle(app, html) {
  if (!String(app?.options?.template ?? "").endsWith(PROMPT_TEMPLATE)) return false;
  const data = app.object;
  if (!data || !html?.find) return false;
  if (!seen.has(app)) {
    seen.add(app);
    data.hasShield = false;
  }
  if (html.find('input[name="hasShield"]').length) return true;
  const row = html.find('input[name="useShield"]').closest("li");
  if (!row.length) return false;
  row.after(
    '<li class="dialog-item flexrow">' +
      '<div class="dialog-item-name">Has a shield</div>' +
      '<div class="dialog-item-input">' +
      `<input type="checkbox" name="hasShield"${data.hasShield ? " checked" : ""}/>` +
      "</div></li>"
  );
  return true;
}
