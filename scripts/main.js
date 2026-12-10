// Sanctum Armor Changes - Foundry V12 / Cyberpunk RED Core 0.92.4 and Foundry V13 / Cyberpunk RED Core 0.93
import { MODULE_ID, armorProfile } from "./rules.js";
import { install, firstCritResetChange } from "./damage.js";
import { installCritBlock } from "./crit.js";
import { injectShieldToggle, injectShieldToggleV2 } from "./prompt.js";
import { injectShieldSpFields } from "./sheet.js";

const SYS = "cyberpunk-red-core";

// Heavy Metalgear: repairing it (ablation back to 0) restores its "first critical".
Hooks.on("preUpdateItem", (item, changes) => {
  if (game.system.id !== SYS || item.type !== "armor") return;
  if (!armorProfile(item.name)?.firstCritNoDamage) return;
  const change = firstCritResetChange(item._source, changes, item.getFlag(MODULE_ID, "firstCritUsed"));
  if (change) foundry.utils.mergeObject(changes, foundry.utils.expandObject(change));
});

// "Has a shield" toggle in CPR's damage application prompt (starts off).
Hooks.on("renderFormApplication", (app, html) => {
  if (game.system.id !== SYS) return;
  try {
    injectShieldToggle(app, html);
  } catch (e) {
    console.warn(`${MODULE_ID} | could not add the shield toggle`, e);
  }
});

// CPR 0.93 (V13): the damage application prompt is a DialogV2.
Hooks.on("renderDialogV2", (app, element) => {
  if (game.system.id !== SYS) return;
  try {
    injectShieldToggleV2(app, element);
  } catch (e) {
    console.warn(`${MODULE_ID} | could not add the shield toggle`, e);
  }
});

// "Shield SP" and "Shield Ablation" rows on the CPR armor item sheet, for armor marked as a shield.
Hooks.on("renderItemSheet", (app, html) => {
  if (game.system.id !== SYS) return;
  try {
    injectShieldSpFields(app, html);
  } catch (e) {
    console.warn(`${MODULE_ID} | could not add the shield SP fields`, e);
  }
});

// CPR 0.93 (V13): the item sheet is an ItemSheetV2.
Hooks.on("renderItemSheetV2", (app, element) => {
  if (game.system.id !== SYS) return;
  try {
    injectShieldSpFields(app, element);
  } catch (e) {
    console.warn(`${MODULE_ID} | could not add the shield SP fields`, e);
  }
});

Hooks.once("ready", async () => {
  if (game.system.id !== SYS) return;
  try {
    const route = (p) => foundry.utils.getRoute(`systems/${SYS}/modules/${p}`);
    const [{ default: CPRActor }, { default: CPRActorUtils }, { default: CPRChat }] = await Promise.all([
      import(route("actor/cpr-actor.js")),
      import(route("utils/ActorUtils.js")),
      import(route("chat/cpr-chat.js")),
    ]);
    if (typeof CPRActor?.prototype?._applyDamage !== "function" ||
        typeof CPRActorUtils?.calculateArmorSP !== "function" ||
        typeof CPRChat?.damageApplication !== "function" ||
        typeof CPRChat?.RenderRollCard !== "function") {
      console.error(`${MODULE_ID} | CPR ${game.system.version} does not have the expected damage functions; armor rules are off.`);
      return;
    }
    install({
      actorProto: CPRActor.prototype,
      ActorUtils: CPRActorUtils,
      Chat: CPRChat,
      resolveActor: (ed) => {
        if (!ed) return null;
        if (ed.token && game.actors.tokens[ed.token]) return game.actors.tokens[ed.token];
        return game.actors.get(ed.actor) ?? null;
      },
      getMessage: (event) => {
        const el = event?.currentTarget;
        const id = el?.closest?.("[data-message-id]")?.dataset?.messageId;
        return id ? game.messages.get(id) : null;
      },
    });
    // ACPAs can't suffer Critical Injuries: stop the sheet's "roll critical injury" for an actor wearing an ACPA.
    try {
      const { default: CPRActorSheet } = await import(route("actor/sheet/cpr-actor-sheet.js"));
      if (!installCritBlock(CPRActorSheet)) console.warn(`${MODULE_ID} | CPR actor sheet has no _rollCriticalInjury; the ACPA critical injury rule is off.`);
    } catch (e) {
      console.warn(`${MODULE_ID} | could not install the ACPA critical injury rule`, e);
    }
    console.log(`${MODULE_ID} | armor rules active (CPR ${game.system.version})`);
  } catch (e) {
    console.error(`${MODULE_ID} | failed to load CPR damage code; armor rules are off.`, e);
  }
});
