use serde::{Deserialize, Serialize};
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
    pub floor_texture: String,
    #[serde(default = "default_tint")]
    pub ambient_tint: [f32; 3],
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
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct TorchDef {
    pub id: String,
    pub x: f32,
    pub y: f32,
    #[serde(default = "default_torch_color")]
    pub color: [f32; 3],
    #[serde(default = "default_flicker")]
    pub flicker_hz: f32,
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
    pub pickups: Vec<PickupDef>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DialogueNode {
    pub id: String,
    pub speaker: String,
    pub text: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct DialogueDoc {
    pub id: String,
    pub title: String,
    pub start: String,
    pub nodes: Vec<DialogueNode>,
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
        assert!(dialogue.nodes.iter().any(|n| n.id == dialogue.start));
    }
}
