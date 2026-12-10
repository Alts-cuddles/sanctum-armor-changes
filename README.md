# Sanctum Armor Changes

Foundry v12 (12.343) + Cyberpunk RED Core 0.92.4. Private Sanctum house rules for heavy armor.
Everything runs inside CPR's normal damage flow: roll damage as usual, then the GM applies it from
CPR's damage card. No settings. The only UI is the "Has a shield" toggle below.

## Rules
| Armor (item name) | Rule |
|---|---|
| Medium Armorjack | SP only ablates from ranged/thrown weapons (CPR `isRanged`). Thrown melee such as the Kendachi Mono-Star (`thrownWeapon`, not ranged) doesn't ablate it. |
| Heavy Armorjack, Heavy Subdermal (Plating/Armor) | Non-AP bullets, arrows and shells do not ablate it. AP bullets and arrows do. Melee always ablates. Explosives (grenades, rockets, C9) ablate as normal, AP or not. |
| Flak, Dragoon Plating, Fire Brand Bunker Gear | +10 SP against grenades, rockets and C9 only (ammo variety grenade/rocket, grenade/rocket launchers, any weapon/ammo named C9). Explosive gun ammo does not count. |
| Light Metalgear | Damage that gets through armor is reduced by 1. |
| Metalgear, Dragoon Plating Metalgear | Tech weapons (Sanctum CPR Hooks "Has Tech Rebuild") and melee weapons incl. martial arts don't halve its SP. |
| Any Hybrid (name contains "hybrid") | -1 damage after armor. Same ablation as Heavy Armorjack: AP bullets/arrows, melee, and explosives (AP or not). Non-AP bullets, arrows and shells do not ablate it. |
| Heavy Metalgear | No half armor from Tech/melee. Its first critical's +5 bonus damage is ignored; the critical injury is still rolled as usual. Repairing the armor (ablation back to 0) restores this. |

Armor is matched when its name appears **anywhere** in the item name, case-insensitively, ignoring
spaces, hyphens and punctuation ("Armor Jack" = "Armorjack", "Metal Gear" = "Metalgear",
"Firebrand Bunker Gear" = "Fire Brand Bunker Gear", "FBBG" = Fire Brand Bunker Gear).
Overlaps use the most specific match, in this order:

1. any "Hybrid" (wins even if another type is also in the name, e.g. "Hybrid Heavy Metalgear")
2. Heavy Metalgear
3. Light Metalgear
4. Dragoon Plating **and** Metalgear (both in the name, either order) → Metalgear rules
5. Heavy Armorjack, Heavy Subdermal
6. Medium Armorjack
7. Fire Brand Bunker Gear, FBBG
8. Dragoon Plating (alone) → Flak rules
9. Flak
10. Metalgear

Plain "Armorjack" (e.g. Light Armorjack) matches nothing.

The armor that counts is the one CPR uses: the highest current SP at the hit location (head or body).

## Has a shield (1.0.5)
Uses CPR's own armor shield marker: on an armor item's settings, turn on **Is a shield** (`system.isShield`; CPR only
shows that checkbox while the armor's Head and Body location are both off). CPR hides the SP fields on a shield, so the
module adds two rows under CPR's shield HP rows on the armor item sheet, **Shield SP** and **Shield Ablation**. They are
stored in the item's existing body SP/ablation (`system.bodyLocation.sp` / `.ablation`) and saved with the normal
`item.update`. That one Shield SP is used for both head and body hits. Only if the body SP was never set (0, no ablation)
and the hit is to the head, the head SP is used instead. You can turn the locations off and mark the shield first, then
set the Shield SP.

When the GM applies damage from the damage card, CPR's prompt gets a **Has a shield** checkbox under "Interpose Shield".
It always starts **off** (and Ctrl-click, which skips the prompt, never adds it). When on, the highest SP among the
target's equipped shields is added to the SP that CPR uses; with no equipped shield, nothing is added.
Half-armor (melee/Tech) still halves the combined SP, shield included.

Shield ablation (1.0.6): "beaten" means the damage is **greater than** the SP, as in CPR (damage equal to SP does not
penetrate). With the toggle on, compare the hit damage with the shield's own SP and with the combined SP (worn armor +
shield), both after any halving (half-armor halves the shield SP too):

- damage <= shield SP: nothing ablates, no damage.
- shield SP < damage <= combined SP: no damage to the actor, the shield ablates, the worn armor does not.
- damage > combined SP: the actor takes damage as usual, and both the shield and the worn armor ablate.

The shield follows its own name-matched Armor Changes rule, otherwise normal CPR ablation; its current SP never goes
below 0. Armor house rules that stop ablation (e.g. Heavy Armorjack vs non-AP) apply to the worn armor only. CPR's own
shield HP step ("Interpose Shield") is untouched: if it stops the hit, no SP is added and the shield SP does not ablate.

Charged Tech shot (1.0.6): if the damage card was rolled with a Tech weapon whose Sanctum CPR Hooks "Charged" toggle
was on, the shield is ignored completely: no shield SP is added, and the armor alone takes the hit as it normally would
against a charged shot (CPR Hooks' half-armor and all armor house rules and armor ablation). The shield still ablates by
its own name rule whenever that hit lands and CPR's Interpose Shield HP did not stop it, even if no damage goes through.
Charged is read from the flags saved on the damage card when it was rolled (`flags.world.isTechWeapon` and
`flags.world.isCharged` of the weapon), not from the weapon's current toggle. Without CPR Hooks nothing changes.

## SOF-45 ACPAs (1.0.6)
The ACPA items in the SOF-45 module ("ACPAs" folder) are matched by name like every other armor and use the rules of the
ACPA Shell listed in their SOF 2045 / Interface RED Volume 5 stat block (pg. 138-142):

| ACPA (item name) | Body SP (item) | Shell (book) | Rules used |
|---|---|---|---|
| Boris | 19 | Heavy Metalgear | Heavy Metalgear |
| Shin DaiOni | 19 | Heavy Metalgear | Heavy Metalgear |
| Neo Standard | 16 | Light Metalgear | Light Metalgear |
| Neo Guardian | 16 | Light Metalgear | Light Metalgear |
| Nyx | 16 | Light Metalgear | Light Metalgear |
| Grasshopper | 15 | Light Metalgear | Light Metalgear |
| Commando | 17 | Hybrid Metalgear | Hybrid |
| Magus | 17 | Hybrid Metalgear | Hybrid |
| Bombardier | 18 | Metalgear | Metalgear |
| "Sewer Rat" | 14 | Salvaged | none (normal CPR armor) |

The ACPA names are checked after all the armor-type names, so a name that also contains an armor type (e.g. "Boris Hybrid
Metalgear") keeps that armor type's rules. The item's Head SP field holds the ACPA's HP (the item text says so); only the
Body SP is armor.

### The "ACPA" effect (1.0.6)
The shell rules above come from the item **name**. The ACPA-only rules come from an **Active Effect named "ACPA"** on the
worn armor (the SOF-45 module, 1.1.2+, puts it on all 10 ACPAs; the match on the effect name is loose and a disabled
effect doesn't count, so disabling it switches these rules off for that armor):
- **Martial arts never halves an ACPA's SP** (SOF 2045: "Martial Arts Attacks and Special Moves don't halve an ACPA's SP"),
  even when the shell rules would otherwise allow it (e.g. Light Metalgear). Other melee, ranged and Tech rules are unchanged.
  This applies to the CPR "Martial Arts" weapon type; unarmed attacks are not martial arts.
- **ACPAs cannot suffer Critical Injuries.** CPR 0.92.4 never rolls an injury while applying damage; the injury is rolled
  from the "roll critical injury" button on the actor sheet. For an actor wearing (equipped) armor with the ACPA effect,
  that button shows a short notice and does nothing. Dragging an injury onto the actor by hand still works (GM override).
- **Critical bonus damage is kept.** The book replaces the injury with "5 damage directly to their HP due to neural feedback"
  (0 for FBC pilots), which is what CPR's critical bonus damage already does (it skips armor), so the bonus damage is applied
  as usual. Heavy Metalgear's "first critical" rule still comes from the name.
- An ACPA that only matches by **name** (no ACPA effect, e.g. an older copy) gets the shell rules only. Add the effect to old
  copies with the "Add ACPA Effect" macro.

## Install
Unzip `sanctum-armor-changes.zip` into `Data/modules/sanctum-armor-changes/` and enable it in the world.

## Tests
`node tests/run-tests.mjs` (uses CPR 0.92.4 source from /workspace/cpr-study), `node tests/hooks-test.mjs`, `node tests/prompt-test.mjs`, `node tests/sheet-test.mjs` and `node tests/acpa-test.mjs`. `CPR_SRC=<CPR 0.93 src/modules> node tests/run-tests.mjs` runs the damage checks against CPR 0.93. `JSDOM_NODE_MODULES=<folder with jsdom> node tests/v13-test.mjs` checks the Foundry V13 / CPR 0.93 shield toggle and sheet rows.

## Changelog
- 1.0.7: works on Foundry V12 with CPR 0.92.4 and Foundry V13 with CPR 0.93. On 0.93 the "Has a shield" toggle is added to CPR's new damage prompt (DialogV2) and the Shield SP/Ablation rows to the new armor sheet (ItemSheetV2). Rules unchanged; V12 unchanged.
- 1.0.6 (also): armor with an Active Effect named "ACPA" is never halved by martial arts, and its wearer can't roll Critical Injuries from the sheet (critical bonus damage stays). Name-only ACPAs get the shell rules only.
- 1.0.6: SOF-45 ACPAs use the rules of their ACPA Shell. Charged Tech shots ignore the shield SP but still ablate the shield. The shield ablates when the damage beats the shield's own SP, even if the combined SP is not beaten (no damage, armor not ablated). Both ablate only when the combined SP is beaten.
- 1.0.5: "Has a shield" toggle on CPR's damage prompt; adds the SP of an equipped shield armor (CPR's `system.isShield`). Shield SP/Ablation fields on the armor sheet for shields; the shield ablates on penetrating hits.
- 1.0.4: armor names match anywhere in the item name, most specific first.
