use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Vec2Def {
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RoomDef {
    pub id: String,
    pub name: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    #[serde(default)]
    pub elevation: i32,
    #[serde(default)]
    pub floor_texture: String,
    #[serde(default = "default_tint")]
    pub ambient_tint: [f32; 3],
    #[serde(default)]
    pub description: String,
}

fn default_tint() -> [f32; 3] {
    [0.85, 0.85, 0.9]
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct WallDef {
    pub id: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    #[serde(default)]
    pub texture: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct GateDef {
    pub id: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    pub lever_x: f32,
    pub lever_y: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SecretWallDef {
    pub id: String,
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
    #[serde(default = "default_secret_hp")]
    pub hp: i32,
    #[serde(default)]
    pub reveal_room_id: String,
}

fn default_secret_hp() -> i32 {
    1
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TorchDef {
    pub id: String,
    pub x: f32,
    pub y: f32,
    #[serde(default = "default_torch_radius")]
    pub radius: f32,
    #[serde(default = "default_torch_intensity")]
    pub intensity: f32,
    #[serde(default = "default_torch_color")]
    pub color: [f32; 3],
    #[serde(default = "default_flicker")]
    pub flicker_hz: f32,
}

fn default_torch_radius() -> f32 {
    140.0
}

fn default_torch_intensity() -> f32 {
    1.0
}

fn default_torch_color() -> [f32; 3] {
    [1.0, 0.72, 0.36]
}

fn default_flicker() -> f32 {
    4.5
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SpawnDef {
    pub id: String,
    pub enemy_id: String,
    pub x: f32,
    pub y: f32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct NpcDef {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub room_id: String,
    pub x: f32,
    pub y: f32,
    #[serde(default)]
    pub elevation: i32,
    #[serde(default)]
    pub sprite_texture: String,
    #[serde(default)]
    pub dialogue_id: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PickupDef {
    pub id: String,
    pub kind: String,
    pub x: f32,
    pub y: f32,
    #[serde(default)]
    pub icon_texture: String,
    #[serde(default)]
    pub label: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LevelDef {
    pub id: String,
    pub name: String,
    pub player_spawn: Vec2Def,
    #[serde(default)]
    pub rooms: Vec<RoomDef>,
    #[serde(default)]
    pub walls: Vec<WallDef>,
    #[serde(default)]
    pub gates: Vec<GateDef>,
    #[serde(default)]
    pub secret_walls: Vec<SecretWallDef>,
    #[serde(default)]
    pub torches: Vec<TorchDef>,
    #[serde(default)]
    pub spawns: Vec<SpawnDef>,
    #[serde(default)]
    pub npcs: Vec<NpcDef>,
    #[serde(default)]
    pub pickups: Vec<PickupDef>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DialogueChoice {
    pub text: String,
    pub next: String,
    #[serde(default)]
    pub condition: Option<String>,
    #[serde(default)]
    pub effects: HashMap<String, bool>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DialogueNode {
    pub id: String,
    pub speaker: String,
    pub text: String,
    #[serde(default)]
    pub choices: Vec<DialogueChoice>,
    #[serde(default)]
    pub effects: HashMap<String, bool>,
    #[serde(default)]
    pub next: Option<String>,
    #[serde(default)]
    pub end: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DialogueDoc {
    pub id: String,
    pub title: String,
    pub start: String,
    pub nodes: Vec<DialogueNode>,
}

pub fn eval_flag_condition(cond: Option<&str>, flags: &HashMap<String, bool>) -> bool {
    let Some(raw) = cond.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    if let Some(neg) = raw.strip_prefix('!') {
        !*flags.get(neg.trim()).unwrap_or(&false)
    } else {
        *flags.get(raw).unwrap_or(&false)
    }
}

pub fn rect_overlaps_circle_aabb(px: f32, py: f32, r: f32, rx: f32, ry: f32, rw: f32, rh: f32) -> bool {
    px + r > rx && px - r < rx + rw && py + r > ry && py - r < ry + rh
}

/// Checks collision in level-space coordinates (top-left origin), cleanly carving out
/// opened secret walls even when they overlap a static dividing wall segment.
pub fn collides_in_level_space(
    level: &LevelDef,
    gate_open: bool,
    secret_wall_open: bool,
    lx: f32,
    ly: f32,
    radius: f32,
) -> bool {
    // If inside an opened secret wall corridor, allow clean passage even across overlapping walls
    if secret_wall_open {
        for sw in &level.secret_walls {
            let inside_passage_y = ly >= sw.y + 4.0 && ly <= sw.y + sw.height - 4.0;
            let near_passage_x = lx + radius > sw.x - 4.0 && lx - radius < sw.x + sw.width + 4.0;
            if inside_passage_y && near_passage_x {
                return false;
            }
        }
    }

    for wall in &level.walls {
        if rect_overlaps_circle_aabb(lx, ly, radius, wall.x, wall.y, wall.width, wall.height) {
            return true;
        }
    }
    if !gate_open {
        for gate in &level.gates {
            if rect_overlaps_circle_aabb(lx, ly, radius, gate.x, gate.y, gate.width, gate.height) {
                return true;
            }
        }
    }
    if !secret_wall_open {
        for sw in &level.secret_walls {
            if rect_overlaps_circle_aabb(lx, ly, radius, sw.x, sw.y, sw.width, sw.height) {
                return true;
            }
        }
    }
    false
}

pub fn load_level(root: &Path) -> Result<LevelDef, String> {
    let raw = fs::read_to_string(root.join("data/levels/sanctuary.json"))
        .map_err(|e| format!("Failed reading sanctuary.json: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Failed parsing sanctuary.json: {e}"))
}

pub fn load_dialogue(root: &Path) -> Result<DialogueDoc, String> {
    let raw = fs::read_to_string(root.join("data/dialogue/innkeeper.json"))
        .map_err(|e| format!("Failed reading innkeeper.json: {e}"))?;
    serde_json::from_str(&raw).map_err(|e| format!("Failed parsing innkeeper.json: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn sanctuary_level_and_dialogue_parse_and_reference_valid_assets() {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let level = load_level(&root).expect("sanctuary.json should parse");
        assert_eq!(level.id, "sanctuary");
        assert_eq!(level.rooms.len(), 3);
        assert_eq!(level.gates.len(), 1);
        assert_eq!(level.secret_walls.len(), 1);
        assert_eq!(level.torches.len(), 3);
        assert_eq!(level.npcs.len(), 1);
        assert_eq!(level.npcs[0].id, "npc_mara");
        for npc in &level.npcs {
            if !npc.sprite_texture.is_empty() {
                assert!(
                    root.join("assets").join(&npc.sprite_texture).exists(),
                    "Missing NPC sprite {}",
                    npc.sprite_texture
                );
            }
        }

        for room in &level.rooms {
            if !room.floor_texture.is_empty() {
                assert!(
                    root.join("assets").join(&room.floor_texture).exists(),
                    "Missing floor texture {}",
                    room.floor_texture
                );
            }
        }
        for pickup in &level.pickups {
            if !pickup.icon_texture.is_empty() {
                assert!(
                    root.join("assets").join(&pickup.icon_texture).exists(),
                    "Missing pickup icon {}",
                    pickup.icon_texture
                );
            }
        }

        let dialogue = load_dialogue(&root).expect("innkeeper.json should parse");
        assert_eq!(dialogue.start, "greeting");
        let start_node = dialogue.nodes.iter().find(|n| n.id == dialogue.start).unwrap();
        assert!(start_node.choices.len() >= 3);
    }

    #[test]
    fn dialogue_conditions_and_secret_wall_carving_work() {
        let mut flags = HashMap::new();
        assert!(!eval_flag_condition(Some("has_signet"), &flags));
        assert!(eval_flag_condition(Some("!alerted_guards"), &flags));
        flags.insert("has_signet".into(), true);
        flags.insert("alerted_guards".into(), true);
        assert!(eval_flag_condition(Some("has_signet"), &flags));
        assert!(!eval_flag_condition(Some("!alerted_guards"), &flags));

        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let level = load_level(&root).unwrap();
        // Center of cracked_east_alcove (512, 168) is blocked before opening, passable after opening
        assert!(collides_in_level_space(&level, false, false, 512.0, 168.0, 10.0));
        assert!(!collides_in_level_space(&level, false, true, 512.0, 168.0, 10.0));
    }
}
