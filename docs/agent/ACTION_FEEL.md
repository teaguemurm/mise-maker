# Director's Console — Action & Feel Lab Contract

When `"combat"` (**Action & Feel Lab**) is enabled in `studio.config.json` → `tabs`, it supports two complementary modes — use either or both depending on your game:

---

## 1. Combat & Attacks (`data/combat/weapons.json`, `data/combat/enemies.json`)

Works for melee, ranged/projectile, and cooldown-based abilities.

### `weapons.json`
```json
{
  "weapons": [
    {
      "id": "iron_blade",
      "name": "Iron Blade",
      "description": "Balanced three-hit combo with crisp cancel window.",
      "icon": "",
      "parry_window_frames": 8,
      "parry_recovery_frames": 14,
      "stamina_regen_per_sec": 28,
      "attacks": [
        {
          "id": "light_1",
          "name": "Slash I",
          "kind": "melee",
          "damage": 18,
          "stagger": 10,
          "stamina_cost": 12,
          "reach_px": 56,
          "arc_degrees": 115,
          "shape": "Arc",
          "windup_frames": 7,
          "active_frames": 4,
          "recovery_frames": 12,
          "cancel_from_frame": 16,
          "dash_lunge_px": 8,
          "sfx_swing": "",
          "sfx_hit": ""
        }
      ]
    }
  ]
}
```

### Optional Ranged / Ability Fields on any Attack
Add any subset of these fields to switch the spatial preview from a melee swing arc into a projectile/cone/AoE preview:
- `"kind": "ranged" | "ability"`
- `"projectile_speed": 620`
- `"spread_deg": 14`
- `"pellet_count": 5`
- `"burst_count": 3`
- `"cooldown_frames": 45`
- `"reload_frames": 72`
- `"aoe_radius": 96`

### `enemies.json`
```json
{
  "enemies": [
    {
      "id": "crypt_knight",
      "name": "Crypt Knight",
      "sprite_sheet": "",
      "max_hp": 90,
      "move_speed": 110,
      "aggro_radius": 240,
      "attack_range": 62,
      "is_ranged": false,
      "windup_frames": 24,
      "active_frames": 6,
      "recovery_frames": 22,
      "damage": 22,
      "sfx_telegraph": "",
      "sfx_hit": ""
    }
  ]
}
```
Enemies can be selected directly in the Action & Feel Lab to scrub their telegraph frames overlaid against the player's parry window and leave enemy-specific LLM feedback (`enemy::<id>`).

---

## 2. Movement & Feel (`data/movement.json` or `data/physics.json`)

For platformers, metroidvanias, top-down action, shooters, or vehicles. Any structured JSON/RON file under `data/` named `movement.*`, `physics.*`, `player.*`, or `locomotion.*` (or containing jump/gravity/speed keys) is automatically discovered.

```json
{
  "move_speed": 260,
  "accel": 1800,
  "decel": 2200,
  "air_control": 0.75,
  "jump_velocity": 540,
  "gravity": 1500,
  "fall_gravity_multiplier": 1.45,
  "coyote_ms": 110,
  "jump_buffer_ms": 120,
  "dash_speed": 640,
  "dash_duration_ms": 150,
  "dash_cooldown_ms": 550
}
```
*(Alternatively specify `jump_height` instead of `jump_velocity` — the jump-arc visualizer derives launch velocity via $v_0 = \sqrt{2 g h}$.)*
