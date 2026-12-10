// Sanctum Armor Changes - adds the "Has a shield" toggle to CPR's damage application prompt.
// Pure DOM/jQuery logic, no Foundry globals, so it can be tested in Node.
// CPR 0.92.4 (Foundry V12): the prompt is a FormApplication; the render hook passes jQuery and app.object is the data.
// CPR 0.93 (Foundry V13): the prompt is a DialogV2 (cprFormPrompt); the render hook passes an HTMLElement, and CPR reads
// every named input of the dialog form into the data object it passes to _applyDamage, so an unchecked box gives false.

const PROMPT_TEMPLATE = "cpr-damage-application-prompt.hbs";
const seen = new WeakSet();
const ROW =
  '<li class="dialog-item flexrow">' +
  '<div class="dialog-item-name">Has a shield</div>' +
  '<div class="dialog-item-input">' +
  '<input type="checkbox" name="hasShield"__CHECKED__/>' +
  "</div></li>";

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
  row.after(ROW.replace("__CHECKED__", data.hasShield ? " checked" : ""));
  return true;
}

/**
 * CPR 0.93 / Foundry V13: called from the renderDialogV2 hook with the dialog's HTMLElement. Only CPR's damage
 * application prompt is touched: a CPR dialog ("cpr-dialog" class) whose form has CPR's useShield and
 * damageReductionRole inputs. Each prompt (one per target) is rendered fresh, so the toggle starts OFF every time.
 * @returns {boolean} true when the toggle is in the prompt
 */
export function injectShieldToggleV2(app, element) {
  const root = element?.querySelector ? element : element?.[0];
  if (!root?.querySelector) return false;
  const classes = app?.options?.classes ?? [];
  const isCprDialog = (Array.isArray(classes) && classes.includes("cpr-dialog")) || root.classList?.contains("cpr-dialog");
  if (!isCprDialog) return false;
  const useShield = root.querySelector('input[name="useShield"]');
  if (!useShield || !root.querySelector('input[name="damageReductionRole"]')) return false;
  if (root.querySelector('input[name="hasShield"]')) return true;
  const row = useShield.closest("li");
  if (!row) return false;
  row.insertAdjacentHTML("afterend", ROW.replace("__CHECKED__", ""));
  return true;
}
