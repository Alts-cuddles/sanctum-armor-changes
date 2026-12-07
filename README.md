# Sanctum Armor Changes

Foundry v12 (12.343) + Cyberpunk RED Core 0.92.4. Private Sanctum house rules for heavy armor.
Everything runs inside CPR's normal damage flow: roll damage as usual, then the GM applies it from
CPR's damage card. No settings, no UI.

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

Names match case-insensitively, ignoring ®/™, punctuation and anything in parentheses, e.g. "Metalgear® (Body)".
The armor that counts is the one CPR uses: the highest current SP at the hit location (head or body).

## Install
Unzip `sanctum-armor-changes-1.0.3.zip` into `Data/modules/sanctum-armor-changes/` and enable it in the world.

## Tests
`node tests/run-tests.mjs` (uses CPR 0.92.4 source from /workspace/cpr-study) and `node tests/hooks-test.mjs`.
