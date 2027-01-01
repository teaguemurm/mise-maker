mod level_data;
mod mise_bridge;

use bevy::audio::Volume;
use bevy::prelude::*;
use bevy::render::render_asset::RenderAssetUsages;
use bevy::render::render_resource::{Extent3d, TextureDimension, TextureFormat};
use level_data::{
    collides_in_level_space, eval_flag_condition, load_dialogue, load_level, DialogueChoice,
    DialogueDoc, LevelDef,
};
use mise_bridge::{MiseBridgePlugin, MiseBridgeState, PlayerTag};
use std::collections::HashMap;
use std::path::PathBuf;

fn primary_npc_world_pos(level: &LevelDef) -> Option<(String, Vec2)> {
    level
        .npcs
        .first()
        .map(|npc| (npc.name.clone(), to_world(npc.x, npc.y)))
}

#[derive(Resource)]
struct ProceduralTextures {
    radial_glow: Handle<Image>,
    vision_cone: Handle<Image>,
    soft_shadow: Handle<Image>,
}

#[derive(Resource)]
struct SanctuaryState {
    level: LevelDef,
    dialogue: Option<DialogueDoc>,
    flags: HashMap<String, bool>,
    gate_open: bool,
    secret_wall_open: bool,
    has_signet: bool,
    has_relic: bool,
    victory_route: String,
    lantern_hooded: bool,
    detection_meter: f32,
    alert_flash_timer: f32,
    active_dialogue_node: Option<String>,
    selected_choice: usize,
    banner_message: String,
    banner_timer: f32,
    prompt_text: String,
    prompt_world_pos: Option<Vec2>,
    walk_phase: f32,
}

impl SanctuaryState {
    fn flag(&self, key: &str) -> bool {
        *self.flags.get(key).unwrap_or(&false)
    }

    fn set_flag(&mut self, key: &str, value: bool) {
        self.flags.insert(key.to_string(), value);
    }

    fn current_objective(&self) -> String {
        if self.has_relic {
            return format!("COMPLETE - Spirit Lantern claimed ({})!", self.victory_route);
        }
        if self.gate_open || self.secret_wall_open {
            return "Enter the Inner Relic Vault and claim the Spirit Lantern [E].".into();
        }
        if self.flag("has_cellar_key") {
            return "Pull the Sanctuary Lever in the Outer Nave [E] to open the Iron Vault Gate.".into();
        }
        if self.flag("knows_secret_wall") {
            return "Pry loose the shimmering cracked wall in the north-east Nave [E] (or find the Signet).".into();
        }
        if self.has_signet {
            return "Return to Mara in the Hearth [E] and show her the Warden's Signet.".into();
        }
        if !self.flag("asked_about_crypt") {
            return "Speak with Mara by the hearth [E] to learn about the sealed vault.".into();
        }
        "Sneak past the Outer Nave guard [Shift to hood lantern] and take the Warden's Signet.".into()
    }

    fn visible_choices(&self) -> Vec<DialogueChoice> {
        let Some(doc) = &self.dialogue else {
            return vec![];
        };
        let Some(node_id) = &self.active_dialogue_node else {
            return vec![];
        };
        let Some(node) = doc.nodes.iter().find(|n| &n.id == node_id) else {
            return vec![];
        };
        node.choices
            .iter()
            .filter(|c| eval_flag_condition(c.condition.as_deref(), &self.flags))
            .cloned()
            .collect()
    }
}

#[derive(Component)]
struct WorldEntity;

#[derive(Component)]
struct GateEntity {
    closed_y: f32,
}

#[derive(Component)]
struct LeverHandle;

#[derive(Component)]
struct SecretWallVisual;

#[derive(Component)]
struct SecretWallGlint;

#[derive(Component)]
struct GuardPatrol {
    base_y: f32,
    dir: f32,
    pause_timer: f32,
}

#[derive(Component)]
struct GuardVisionCone;

#[derive(Component)]
struct GuardAlertBadge;

#[derive(Component)]
struct PlayerLanternGlow;

#[derive(Component)]
struct TorchGlow {
    base_alpha: f32,
    hz: f32,
    base_size: f32,
}

#[derive(Component)]
struct PickupEntity {
    id: String,
    base_y: f32,
}

#[derive(Component)]
struct DustMote {
    base_x: f32,
    base_y: f32,
    phase: f32,
    speed: f32,
}

#[derive(Component)]
struct ObjectiveHudText;

#[derive(Component)]
struct StatusHudText;

#[derive(Component)]
struct ToastBannerNode;

#[derive(Component)]
struct ToastBannerText;

#[derive(Component)]
struct WorldPromptNode;

#[derive(Component)]
struct WorldPromptText;

#[derive(Component)]
struct DialoguePanelRoot;

#[derive(Component)]
struct DialogueSpeakerText;

#[derive(Component)]
struct DialogueBodyText;

#[derive(Component)]
struct DialogueChoicesText;

#[derive(Component)]
struct VictoryModalRoot;

#[derive(Component)]
struct VictorySummaryText;

#[derive(Component)]
struct AlertVignetteNode;

#[derive(Component)]
struct MainCamera;

fn to_world(x: f32, y: f32) -> Vec2 {
    Vec2::new(x - 384.0, 240.0 - y)
}

fn from_world(p: Vec2) -> Vec2 {
    Vec2::new(p.x + 384.0, 240.0 - p.y)
}

fn build_radial_glow_image(size: u32) -> Image {
    let mut data = vec![0u8; (size * size * 4) as usize];
    let half = size as f32 * 0.5;
    for y in 0..size {
        for x in 0..size {
            let dx = (x as f32 + 0.5 - half) / half;
            let dy = (y as f32 + 0.5 - half) / half;
            let d = (dx * dx + dy * dy).sqrt().clamp(0.0, 1.0);
            let falloff = (1.0 - d).powf(2.1);
            let idx = ((y * size + x) * 4) as usize;
            data[idx] = 255;
            data[idx + 1] = 255;
            data[idx + 2] = 255;
            data[idx + 3] = (falloff * 255.0) as u8;
        }
    }
    Image::new(
        Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD,
    )
}

fn build_vision_cone_image(size: u32) -> Image {
    // Cone pointing straight UP (+Y in Bevy sprite space -> top of image y=0, apex at bottom center)
    let mut data = vec![0u8; (size * size * 4) as usize];
    let cx = size as f32 * 0.5;
    let apex_y = size as f32 - 2.0;
    let max_len = size as f32 - 4.0;
    let half_angle = 0.52_f32; // ~30 deg half-angle

    for y in 0..size {
        for x in 0..size {
            let dx = x as f32 + 0.5 - cx;
            let dy = apex_y - (y as f32 + 0.5);
            let idx = ((y * size + x) * 4) as usize;
            if dy <= 0.0 {
                continue;
            }
            let dist = (dx * dx + dy * dy).sqrt();
            if dist > max_len {
                continue;
            }
            let ang = (dx.abs()).atan2(dy);
            if ang <= half_angle {
                let radial = (1.0 - dist / max_len).powf(1.25);
                let edge = ((half_angle - ang) / 0.12).clamp(0.0, 1.0);
                let rim = if (dist - max_len).abs() < 2.2 { 1.4 } else { 1.0 };
                let alpha = (radial * edge * rim * 175.0).clamp(0.0, 210.0) as u8;
                data[idx] = 255;
                data[idx + 1] = 255;
                data[idx + 2] = 255;
                data[idx + 3] = alpha;
            }
        }
    }
    Image::new(
        Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD,
    )
}

fn build_soft_shadow_image(size: u32) -> Image {
    let mut data = vec![0u8; (size * size * 4) as usize];
    let half = size as f32 * 0.5;
    for y in 0..size {
        for x in 0..size {
            let dx = (x as f32 + 0.5 - half) / half;
            let dy = ((y as f32 + 0.5 - half) / half) * 1.45;
            let d = (dx * dx + dy * dy).sqrt().clamp(0.0, 1.0);
            let a = (1.0 - d * d).clamp(0.0, 1.0) * 155.0;
            let idx = ((y * size + x) * 4) as usize;
            data[idx] = 8;
            data[idx + 1] = 10;
            data[idx + 2] = 16;
            data[idx + 3] = a as u8;
        }
    }
    Image::new(
        Extent3d {
            width: size,
            height: size,
            depth_or_array_layers: 1,
        },
        TextureDimension::D2,
        data,
        TextureFormat::Rgba8UnormSrgb,
        RenderAssetUsages::RENDER_WORLD,
    )
}

fn main() {
    let capture_views_mode = std::env::args().any(|a| a == "--capture-views");
    let root = PathBuf::from(".");
    let level = load_level(&root).expect("Failed to load data/levels/sanctuary.json");
    let dialogue = load_dialogue(&root).ok();

    App::new()
        .insert_resource(ClearColor(Color::srgb(0.04, 0.05, 0.085)))
        .insert_resource(SanctuaryState {
            level,
            dialogue,
            flags: HashMap::new(),
            gate_open: false,
            secret_wall_open: false,
            has_signet: false,
            has_relic: false,
            victory_route: String::new(),
            lantern_hooded: false,
            detection_meter: 0.0,
            alert_flash_timer: 0.0,
            active_dialogue_node: None,
            selected_choice: 0,
            banner_message: String::new(),
            banner_timer: 0.0,
            prompt_text: String::new(),
            prompt_world_pos: None,
            walk_phase: 0.0,
        })
        .add_plugins(
            DefaultPlugins
                .set(ImagePlugin::default_nearest())
                .set(WindowPlugin {
                    primary_window: Some(Window {
                        title: "Lantern Ward - Stealth Mystery (Rust + Bevy)".into(),
                        resolution: (1120.0_f32, 640.0_f32).into(),
                        ..default()
                    }),
                    ..default()
                }),
        )
        .add_plugins(MiseBridgePlugin { capture_views_mode })
        .add_systems(Startup, setup_scene)
        .add_systems(
            Update,
            (
                process_live_commands,
                handle_dialogue_input,
                move_player_and_lantern,
                update_guards_and_stealth,
                update_world_anim,
                handle_interact_and_reload,
                update_world_prompt_and_hud,
                update_dialogue_and_victory_ui,
            )
                .chain(),
        )
        .run();
}

fn spawn_level_geometry(
    commands: &mut Commands,
    asset_server: &AssetServer,
    proc_tex: &ProceduralTextures,
    level: &LevelDef,
) {
    let floor_tex: Handle<Image> = asset_server.load("textures/floor_stone.png");
    let wall_tex: Handle<Image> = asset_server.load("textures/wall_brick.png");

    // 1. Rooms — tiled crisp stone floor slabs with ambient tint & subtle checkerboard variation
    for room in &level.rooms {
        let tile = 32.0;
        let cols = (room.width / tile).ceil() as i32;
        let rows = (room.height / tile).ceil() as i32;
        let r_base = room.ambient_tint[0];
        let g_base = room.ambient_tint[1];
        let b_base = room.ambient_tint[2];

        // Dark recessed floor outline behind room
        let rc = to_world(room.x + room.width * 0.5, room.y + room.height * 0.5);
        commands.spawn((
            WorldEntity,
            Sprite {
                color: Color::srgb(0.08, 0.10, 0.15),
                custom_size: Some(Vec2::new(room.width + 8.0, room.height + 8.0)),
                ..default()
            },
            Transform::from_xyz(rc.x, rc.y, -0.5),
        ));

        for row in 0..rows {
            for col in 0..cols {
                let tx = room.x + col as f32 * tile;
                let ty = room.y + row as f32 * tile;
                let tw = (room.x + room.width - tx).min(tile);
                let th = (room.y + room.height - ty).min(tile);
                if tw <= 0.5 || th <= 0.5 {
                    continue;
                }
                let p = to_world(tx + tw * 0.5, ty + th * 0.5);
                let checker = if (col + row) % 2 == 0 { 0.62 } else { 0.55 };
                let elev_boost = if room.elevation > 0 { 1.12 } else { 1.0 };
                commands.spawn((
                    WorldEntity,
                    Sprite {
                        image: floor_tex.clone(),
                        color: Color::srgb(
                            (r_base * checker * elev_boost).min(1.0),
                            (g_base * checker * elev_boost).min(1.0),
                            (b_base * checker * elev_boost).min(1.0),
                        ),
                        custom_size: Some(Vec2::new(tw, th)),
                        ..default()
                    },
                    Transform::from_xyz(p.x, p.y, 0.0),
                ));
            }
        }

        // Diegetic room name carved lightly into the upper stone floor
        let label_pos = to_world(room.x + 14.0, room.y + 18.0);
        commands.spawn((
            WorldEntity,
            Text2d::new(room.name.to_uppercase()),
            TextFont {
                font_size: 10.5,
                ..default()
            },
            TextColor(Color::srgba(0.78, 0.85, 0.94, 0.52)),
            bevy::sprite::Anchor::TopLeft,
            Transform::from_xyz(label_pos.x, label_pos.y, 0.6),
        ));
    }

    // @mise-decor Hearth woven rug vignette in Broken Lantern Hearth
    let rug_pos = to_world(144.0, 226.0);
    commands.spawn((
        WorldEntity,
        Sprite {
            color: Color::srgba(0.45, 0.22, 0.16, 0.72),
            custom_size: Some(Vec2::new(96.0, 62.0)),
            ..default()
        },
        Transform::from_xyz(rug_pos.x, rug_pos.y, 0.25),
    ));
    commands.spawn((
        WorldEntity,
        Sprite {
            color: Color::srgba(0.76, 0.54, 0.24, 0.55),
            custom_size: Some(Vec2::new(86.0, 52.0)),
            ..default()
        },
        Transform::from_xyz(rug_pos.x, rug_pos.y, 0.26),
    ));
    commands.spawn((
        WorldEntity,
        Sprite {
            color: Color::srgba(0.38, 0.18, 0.15, 0.82),
            custom_size: Some(Vec2::new(80.0, 46.0)),
            ..default()
        },
        Transform::from_xyz(rug_pos.x, rug_pos.y, 0.27),
    ));

    // @mise-decor Raised Vault Threshold stone steps & sacred Relic Altar Pedestal
    let step_pos = to_world(526.0, 240.0);
    commands.spawn((
        WorldEntity,
        Sprite {
            color: Color::srgba(0.42, 0.56, 0.66, 0.55),
            custom_size: Some(Vec2::new(14.0, 64.0)),
            ..default()
        },
        Transform::from_xyz(step_pos.x, step_pos.y, 0.35),
    ));
    // @mise-decor Relic altar dais under the spirit_lantern_relic pickup
    let altar_pos = to_world(648.0, 240.0);
    commands.spawn((
        WorldEntity,
        Sprite {
            color: Color::srgb(0.24, 0.32, 0.42),
            custom_size: Some(Vec2::new(56.0, 56.0)),
            ..default()
        },
        Transform::from_xyz(altar_pos.x, altar_pos.y, 0.35),
    ));
    commands.spawn((
        WorldEntity,
        Sprite {
            color: Color::srgb(0.36, 0.52, 0.64),
            custom_size: Some(Vec2::new(42.0, 42.0)),
            ..default()
        },
        Transform::from_xyz(altar_pos.x, altar_pos.y, 0.38),
    ));
    commands.spawn((
        WorldEntity,
        Sprite {
            image: proc_tex.radial_glow.clone(),
            color: Color::srgba(0.38, 0.90, 0.98, 0.48),
            custom_size: Some(Vec2::splat(118.0)),
            ..default()
        },
        Transform::from_xyz(altar_pos.x, altar_pos.y, 0.45),
    ));

    // 2. Walls — tiled 2.5D brick masonry with top bevel & ground drop shadow
    // Skip wall sub-tiles overlapping a secret_wall so breaking the secret wall reveals an actual passage.
    for wall in &level.walls {
        let overlaps_secret = |rx: f32, ry: f32, rw: f32, rh: f32| -> bool {
            level.secret_walls.iter().any(|sw| {
                rx < sw.x + sw.width - 0.5
                    && rx + rw > sw.x + 0.5
                    && ry < sw.y + sw.height - 0.5
                    && ry + rh > sw.y + 0.5
            })
        };

        // Tile 16x16 brick texture across wall (carving out secret wall alcoves cleanly)
        let tile = 16.0;
        let cols = (wall.width / tile).ceil() as i32;
        let rows = (wall.height / tile).ceil() as i32;
        for row in 0..rows {
            for col in 0..cols {
                let tx = wall.x + col as f32 * tile;
                let ty = wall.y + row as f32 * tile;
                let tw = (wall.x + wall.width - tx).min(tile);
                let th = (wall.y + wall.height - ty).min(tile);
                if tw <= 0.5 || th <= 0.5 || overlaps_secret(tx, ty, tw, th) {
                    continue;
                }
                let p = to_world(tx + tw * 0.5, ty + th * 0.5);
                // Drop shadow south of tile
                commands.spawn((
                    WorldEntity,
                    Sprite {
                        color: Color::srgba(0.02, 0.03, 0.06, 0.52),
                        custom_size: Some(Vec2::new(tw + 2.0, th + 5.0)),
                        ..default()
                    },
                    Transform::from_xyz(p.x + 1.0, p.y - 3.5, 1.4),
                ));
                commands.spawn((
                    WorldEntity,
                    Sprite {
                        image: wall_tex.clone(),
                        color: Color::srgb(0.84, 0.88, 0.96),
                        custom_size: Some(Vec2::new(tw, th)),
                        ..default()
                    },
                    Transform::from_xyz(p.x, p.y, 2.0),
                ));
                // Subtle top bevel on horizontal walls
                if wall.width > wall.height {
                    commands.spawn((
                        WorldEntity,
                        Sprite {
                            color: Color::srgba(0.86, 0.92, 1.0, 0.22),
                            custom_size: Some(Vec2::new(tw, 3.0)),
                            ..default()
                        },
                        Transform::from_xyz(p.x, p.y + th * 0.5 - 1.5, 2.15),
                    ));
                }
            }
        }
    }

    // 3. Iron Vault Gate (doorway jambs + retracting iron portcullis) & Mechanical Lever
    for gate in &level.gates {
        let center = to_world(gate.x + gate.width * 0.5, gate.y + gate.height * 0.5);
        // Stone archway floor threshold & jamb posts (stay visible when gate opens)
        commands.spawn((
            WorldEntity,
            Sprite {
                color: Color::srgba(0.28, 0.34, 0.44, 0.85),
                custom_size: Some(Vec2::new(gate.width + 6.0, gate.height)),
                ..default()
            },
            Transform::from_xyz(center.x, center.y, 0.4),
        ));
        for jamb_y in [gate.height * 0.5 + 2.0, -(gate.height * 0.5 + 2.0)] {
            commands.spawn((
                WorldEntity,
                Sprite {
                    color: Color::srgb(0.56, 0.62, 0.72),
                    custom_size: Some(Vec2::new(gate.width + 6.0, 6.0)),
                    ..default()
                },
                Transform::from_xyz(center.x, center.y + jamb_y, 3.2),
            ));
        }

        commands
            .spawn((
                WorldEntity,
                GateEntity { closed_y: center.y },
                Sprite {
                    color: Color::srgb(0.38, 0.24, 0.18),
                    custom_size: Some(Vec2::new(gate.width, gate.height)),
                    ..default()
                },
                Transform::from_xyz(center.x, center.y, 3.0),
            ))
            .with_children(|parent| {
                // Vertical iron bars & brass crossbands
                for offset in [-4.5_f32, 0.0, 4.5] {
                    parent.spawn((
                        Sprite {
                            color: Color::srgb(0.72, 0.56, 0.36),
                            custom_size: Some(Vec2::new(2.5, gate.height - 4.0)),
                            ..default()
                        },
                        Transform::from_xyz(offset, 0.0, 0.1),
                    ));
                }
                for by in [-18.0_f32, 0.0, 18.0] {
                    parent.spawn((
                        Sprite {
                            color: Color::srgb(0.92, 0.70, 0.34),
                            custom_size: Some(Vec2::new(gate.width + 2.0, 3.5)),
                            ..default()
                        },
                        Transform::from_xyz(0.0, by, 0.2),
                    ));
                }
            });

        // Mechanical lever plate + handle
        let lever = to_world(gate.lever_x, gate.lever_y);
        commands.spawn((
            WorldEntity,
            Sprite {
                color: Color::srgb(0.24, 0.28, 0.36),
                custom_size: Some(Vec2::new(22.0, 16.0)),
                ..default()
            },
            Transform::from_xyz(lever.x, lever.y, 2.6),
        ));
        commands.spawn((
            WorldEntity,
            LeverHandle,
            Sprite {
                color: Color::srgb(0.96, 0.72, 0.26),
                custom_size: Some(Vec2::new(5.0, 18.0)),
                ..default()
            },
            Transform::from_xyz(lever.x, lever.y + 4.0, 2.8)
                .with_rotation(Quat::from_rotation_z(0.38)),
        ));
        commands.spawn((
            WorldEntity,
            Text2d::new("LEVER"),
            TextFont {
                font_size: 9.0,
                ..default()
            },
            TextColor(Color::srgba(0.96, 0.84, 0.52, 0.85)),
            Transform::from_xyz(lever.x, lever.y - 16.0, 2.9),
        ));
    }

    // 4. Secret Cracked Wall (with open alcove floor beneath + golden glint when known)
    for sw in &level.secret_walls {
        let center = to_world(sw.x + sw.width * 0.5, sw.y + sw.height * 0.5);
        // Dark stone passage floor visible once the cracked wall crumbles away
        commands.spawn((
            WorldEntity,
            Sprite {
                color: Color::srgba(0.18, 0.22, 0.30, 0.92),
                custom_size: Some(Vec2::new(sw.width + 4.0, sw.height)),
                ..default()
            },
            Transform::from_xyz(center.x, center.y, 0.4),
        ));
        commands
            .spawn((
                WorldEntity,
                SecretWallVisual,
                Sprite {
                    image: wall_tex.clone(),
                    color: Color::srgb(0.70, 0.68, 0.80),
                    custom_size: Some(Vec2::new(sw.width, sw.height)),
                    ..default()
                },
                Transform::from_xyz(center.x, center.y, 2.5),
            ))
            .with_children(|parent| {
                // Dark mortar crack tells
                parent.spawn((
                    Sprite {
                        color: Color::srgba(0.08, 0.08, 0.12, 0.85),
                        custom_size: Some(Vec2::new(2.5, sw.height * 0.62)),
                        ..default()
                    },
                    Transform::from_xyz(-2.0, 3.0, 0.1).with_rotation(Quat::from_rotation_z(0.18)),
                ));
                parent.spawn((
                    Sprite {
                        color: Color::srgba(0.08, 0.08, 0.12, 0.85),
                        custom_size: Some(Vec2::new(2.0, sw.height * 0.42)),
                        ..default()
                    },
                    Transform::from_xyz(2.5, -5.0, 0.1).with_rotation(Quat::from_rotation_z(-0.22)),
                ));
            });

        // Golden glint halo (hidden/faint until knows_secret_wall flag is set)
        commands.spawn((
            WorldEntity,
            SecretWallGlint,
            Sprite {
                image: proc_tex.radial_glow.clone(),
                color: Color::srgba(1.0, 0.85, 0.36, 0.0),
                custom_size: Some(Vec2::new(52.0, 74.0)),
                ..default()
            },
            Transform::from_xyz(center.x, center.y, 2.7),
        ));
    }

    // 5. Torches — soft layered radial glow + glowing wall sconce fixture
    for torch in &level.torches {
        let p = to_world(torch.x, torch.y);
        let glow_size = (torch.radius * 1.45).clamp(130.0, 240.0);
        commands.spawn((
            WorldEntity,
            TorchGlow {
                base_alpha: (0.26 * torch.intensity).clamp(0.18, 0.42),
                hz: torch.flicker_hz,
                base_size: glow_size,
            },
            Sprite {
                image: proc_tex.radial_glow.clone(),
                color: Color::srgba(torch.color[0], torch.color[1], torch.color[2], 0.28),
                custom_size: Some(Vec2::splat(glow_size)),
                ..default()
            },
            Transform::from_xyz(p.x, p.y, 1.1),
        ));
        // Inner hot core & brass sconce ring
        commands.spawn((
            WorldEntity,
            Sprite {
                color: Color::srgb(0.32, 0.24, 0.18),
                custom_size: Some(Vec2::splat(10.0)),
                ..default()
            },
            Transform::from_xyz(p.x, p.y, 2.3),
        ));
        commands.spawn((
            WorldEntity,
            Sprite {
                color: Color::srgb(
                    (torch.color[0] * 1.15).min(1.0),
                    (torch.color[1] * 1.15).min(1.0),
                    (torch.color[2] * 1.15).min(1.0),
                ),
                custom_size: Some(Vec2::splat(6.0)),
                ..default()
            },
            Transform::from_xyz(p.x, p.y, 2.4),
        ));
    }

    // 6. Data-driven NPCs from data/levels/sanctuary.json (e.g., Mara in Hearth Room)
    for npc in &level.npcs {
        let npc_pos = to_world(npc.x, npc.y);
        let sprite_path = if npc.sprite_texture.is_empty() {
            "textures/mara_sprite.png".to_string()
        } else {
            npc.sprite_texture.clone()
        };
        commands.spawn((
            WorldEntity,
            Sprite {
                image: proc_tex.soft_shadow.clone(),
                custom_size: Some(Vec2::new(28.0, 14.0)),
                ..default()
            },
            Transform::from_xyz(npc_pos.x, npc_pos.y - 12.0, 3.6),
        ));
        commands.spawn((
            WorldEntity,
            Sprite {
                image: asset_server.load(sprite_path),
                custom_size: Some(Vec2::splat(30.0)),
                ..default()
            },
            Transform::from_xyz(npc_pos.x, npc_pos.y, 4.0),
        ));
        commands.spawn((
            WorldEntity,
            Text2d::new(npc.name.clone()),
            TextFont {
                font_size: 10.5,
                ..default()
            },
            TextColor(Color::srgb(0.98, 0.82, 0.44)),
            Transform::from_xyz(npc_pos.x, npc_pos.y + 22.0, 6.0),
        ));
    }

    // 7. Patrol Guards (with translucent vision cone + alert badge)
    for sp in &level.spawns {
        let p = to_world(sp.x, sp.y);
        commands
            .spawn((
                WorldEntity,
                GuardPatrol {
                    base_y: p.y,
                    dir: 1.0,
                    pause_timer: 0.0,
                },
                Sprite {
                    image: asset_server.load("textures/guard.png"),
                    custom_size: Some(Vec2::splat(30.0)),
                    ..default()
                },
                Transform::from_xyz(p.x, p.y, 4.2),
            ))
            .with_children(|parent| {
                // Ground shadow
                parent.spawn((
                    Sprite {
                        image: proc_tex.soft_shadow.clone(),
                        custom_size: Some(Vec2::new(28.0, 14.0)),
                        ..default()
                    },
                    Transform::from_xyz(0.0, -12.0, -0.4),
                ));
                // Vision cone child (rotates with patrol dir)
                parent.spawn((
                    GuardVisionCone,
                    Sprite {
                        image: proc_tex.vision_cone.clone(),
                        color: Color::srgba(1.0, 0.74, 0.28, 0.34),
                        custom_size: Some(Vec2::new(132.0, 128.0)),
                        ..default()
                    },
                    Transform::from_xyz(0.0, 60.0, -1.2),
                ));
                // Alert '!' badge above guard
                parent.spawn((
                    GuardAlertBadge,
                    Text2d::new(""),
                    TextFont {
                        font_size: 16.0,
                        ..default()
                    },
                    TextColor(Color::srgb(1.0, 0.34, 0.30)),
                    Transform::from_xyz(0.0, 26.0, 2.0),
                ));
            });
    }

    // 8. Pickups (Warden's Signet & Spirit Lantern Relic with transparent pixel art + halo!)
    for pk in &level.pickups {
        let p = to_world(pk.x, pk.y);
        let is_relic = pk.id == "spirit_lantern_relic";
        let size = if is_relic { 38.0 } else { 26.0 };
        let sprite = if !pk.icon_texture.is_empty() {
            Sprite {
                image: asset_server.load(pk.icon_texture.clone()),
                custom_size: Some(Vec2::splat(size)),
                ..default()
            }
        } else {
            Sprite {
                color: Color::srgb(0.95, 0.85, 0.3),
                custom_size: Some(Vec2::splat(20.0)),
                ..default()
            }
        };
        commands
            .spawn((
                WorldEntity,
                PickupEntity {
                    id: pk.id.clone(),
                    base_y: p.y,
                },
                sprite,
                Transform::from_xyz(p.x, p.y, 4.3),
            ))
            .with_children(|parent| {
                parent.spawn((
                    Sprite {
                        image: proc_tex.radial_glow.clone(),
                        color: if is_relic {
                            Color::srgba(0.42, 0.94, 1.0, 0.52)
                        } else {
                            Color::srgba(1.0, 0.84, 0.36, 0.45)
                        },
                        custom_size: Some(Vec2::splat(if is_relic { 68.0 } else { 44.0 })),
                        ..default()
                    },
                    Transform::from_xyz(0.0, 0.0, -0.3),
                ));
            });
    }

    // 9. Ambient dust motes drifting across rooms
    for i in 0..18 {
        let rx = 60.0 + ((i * 97) % 640) as f32;
        let ry = 128.0 + ((i * 61) % 220) as f32;
        let wp = to_world(rx, ry);
        commands.spawn((
            WorldEntity,
            DustMote {
                base_x: wp.x,
                base_y: wp.y,
                phase: i as f32 * 0.77,
                speed: 0.7 + (i % 4) as f32 * 0.25,
            },
            Sprite {
                image: proc_tex.radial_glow.clone(),
                color: if rx > 512.0 {
                    Color::srgba(0.45, 0.92, 1.0, 0.35)
                } else {
                    Color::srgba(1.0, 0.82, 0.44, 0.32)
                },
                custom_size: Some(Vec2::splat(6.0)),
                ..default()
            },
            Transform::from_xyz(wp.x, wp.y, 4.8),
        ));
    }

    // 10. Player Explorer with ground shadow + personal hoodable Lantern glow
    let spawn = to_world(level.player_spawn.x, level.player_spawn.y);
    commands
        .spawn((
            WorldEntity,
            PlayerTag,
            Sprite {
                image: asset_server.load("textures/explorer.png"),
                custom_size: Some(Vec2::splat(30.0)),
                ..default()
            },
            Transform::from_xyz(spawn.x, spawn.y, 5.0),
        ))
        .with_children(|parent| {
            parent.spawn((
                Sprite {
                    image: proc_tex.soft_shadow.clone(),
                    custom_size: Some(Vec2::new(26.0, 12.0)),
                    ..default()
                },
                Transform::from_xyz(0.0, -12.0, -0.3),
            ));
            parent.spawn((
                PlayerLanternGlow,
                Sprite {
                    image: proc_tex.radial_glow.clone(),
                    color: Color::srgba(1.0, 0.78, 0.42, 0.32),
                    custom_size: Some(Vec2::splat(155.0)),
                    ..default()
                },
                Transform::from_xyz(0.0, 2.0, -1.5),
            ));
        });
}

fn setup_scene(
    mut commands: Commands,
    asset_server: Res<AssetServer>,
    mut images: ResMut<Assets<Image>>,
    state: Res<SanctuaryState>,
) {
    let proc_tex = ProceduralTextures {
        radial_glow: images.add(build_radial_glow_image(96)),
        vision_cone: images.add(build_vision_cone_image(128)),
        soft_shadow: images.add(build_soft_shadow_image(48)),
    };

    commands.spawn((
        MainCamera,
        Camera2d,
        OrthographicProjection {
            scale: 0.76,
            ..OrthographicProjection::default_2d()
        },
    ));

    // Loop soft crypt ambience audio
    commands.spawn((
        AudioPlayer::new(asset_server.load("audio/crypt_ambience.wav")),
        PlaybackSettings::LOOP.with_volume(Volume::new(0.22)),
    ));

    spawn_level_geometry(&mut commands, &asset_server, &proc_tex, &state.level);
    commands.insert_resource(proc_tex);

    // Red alert edge vignette overlay (hidden unless spotted)
    commands.spawn((
        AlertVignetteNode,
        Node {
            position_type: PositionType::Absolute,
            left: Val::Px(0.0),
            top: Val::Px(0.0),
            width: Val::Percent(100.0),
            height: Val::Percent(100.0),
            border: UiRect::all(Val::Px(8.0)),
            ..default()
        },
        BorderColor(Color::srgba(0.95, 0.22, 0.20, 0.0)),
        BackgroundColor(Color::NONE),
    ));

    // Top-left Quest Objective Card
    commands
        .spawn((
            Node {
                position_type: PositionType::Absolute,
                top: Val::Px(12.0),
                left: Val::Px(14.0),
                max_width: Val::Px(640.0),
                padding: UiRect::axes(Val::Px(14.0), Val::Px(9.0)),
                border: UiRect::all(Val::Px(1.5)),
                flex_direction: FlexDirection::Column,
                row_gap: Val::Px(3.0),
                ..default()
            },
            BackgroundColor(Color::srgba(0.06, 0.08, 0.13, 0.90)),
            BorderColor(Color::srgba(0.86, 0.66, 0.28, 0.65)),
        ))
        .with_children(|parent| {
            parent.spawn((
                Text::new("LANTERN WARD - ACTIVE OBJECTIVE"),
                TextFont {
                    font_size: 10.5,
                    ..default()
                },
                TextColor(Color::srgb(0.95, 0.76, 0.34)),
            ));
            parent.spawn((
                ObjectiveHudText,
                Text::new(state.current_objective()),
                TextFont {
                    font_size: 13.5,
                    ..default()
                },
                TextColor(Color::srgb(0.92, 0.95, 0.99)),
            ));
        });

    // Top-right Inventory & Stealth Status Strip
    commands
        .spawn((
            Node {
                position_type: PositionType::Absolute,
                top: Val::Px(12.0),
                right: Val::Px(14.0),
                padding: UiRect::axes(Val::Px(12.0), Val::Px(9.0)),
                border: UiRect::all(Val::Px(1.5)),
                ..default()
            },
            BackgroundColor(Color::srgba(0.06, 0.08, 0.13, 0.90)),
            BorderColor(Color::srgba(0.32, 0.44, 0.60, 0.65)),
        ))
        .with_children(|parent| {
            parent.spawn((
                StatusHudText,
                Text::new("Signet: -  |  Key: -  |  Stealth: Quiet  |  Lantern: Bright"),
                TextFont {
                    font_size: 12.0,
                    ..default()
                },
                TextColor(Color::srgb(0.84, 0.90, 0.96)),
            ));
        });

    // Center-top transient Toast Banner
    commands
        .spawn((
            ToastBannerNode,
            Visibility::Hidden,
            Node {
                position_type: PositionType::Absolute,
                top: Val::Px(68.0),
                left: Val::Percent(50.0),
                margin: UiRect::left(Val::Px(-220.0)),
                width: Val::Px(440.0),
                justify_content: JustifyContent::Center,
                padding: UiRect::axes(Val::Px(14.0), Val::Px(7.0)),
                border: UiRect::all(Val::Px(1.5)),
                ..default()
            },
            BackgroundColor(Color::srgba(0.09, 0.12, 0.19, 0.94)),
            BorderColor(Color::srgb(0.94, 0.60, 0.26)),
        ))
        .with_children(|parent| {
            parent.spawn((
                ToastBannerText,
                Text::new(""),
                TextFont {
                    font_size: 12.5,
                    ..default()
                },
                TextColor(Color::srgb(0.98, 0.94, 0.86)),
            ));
        });

    // Floating Contextual [E] Prompt Pill (repositioned over nearest interactable)
    commands
        .spawn((
            WorldPromptNode,
            Visibility::Hidden,
            Node {
                position_type: PositionType::Absolute,
                left: Val::Px(0.0),
                top: Val::Px(0.0),
                padding: UiRect::axes(Val::Px(10.0), Val::Px(5.0)),
                border: UiRect::all(Val::Px(1.5)),
                ..default()
            },
            BackgroundColor(Color::srgba(0.07, 0.10, 0.16, 0.94)),
            BorderColor(Color::srgb(0.96, 0.78, 0.34)),
        ))
        .with_children(|parent| {
            parent.spawn((
                WorldPromptText,
                Text::new("[E] Interact"),
                TextFont {
                    font_size: 12.0,
                    ..default()
                },
                TextColor(Color::srgb(1.0, 0.90, 0.56)),
            ));
        });

    // Bottom-center Controls Hint Strip
    commands
        .spawn((
            Node {
                position_type: PositionType::Absolute,
                bottom: Val::Px(10.0),
                left: Val::Px(14.0),
                padding: UiRect::axes(Val::Px(12.0), Val::Px(6.0)),
                border: UiRect::all(Val::Px(1.0)),
                ..default()
            },
            BackgroundColor(Color::srgba(0.05, 0.07, 0.11, 0.82)),
            BorderColor(Color::srgba(0.28, 0.36, 0.50, 0.55)),
        ))
        .with_children(|parent| {
            parent.spawn((
                Text::new("WASD / Arrows Move  |  E / Space Interact  |  Shift Hood Lantern  |  R Reset  |  \\ Capture"),
                TextFont {
                    font_size: 11.5,
                    ..default()
                },
                TextColor(Color::srgb(0.72, 0.80, 0.90)),
            ));
        });

    // Interactive RPG Dialogue Panel (bottom-center, hidden until talking to Mara)
    commands
        .spawn((
            DialoguePanelRoot,
            Visibility::Hidden,
            Node {
                position_type: PositionType::Absolute,
                bottom: Val::Px(42.0),
                left: Val::Percent(50.0),
                margin: UiRect::left(Val::Px(-360.0)),
                width: Val::Px(720.0),
                padding: UiRect::all(Val::Px(14.0)),
                border: UiRect::all(Val::Px(2.0)),
                flex_direction: FlexDirection::Row,
                column_gap: Val::Px(16.0),
                align_items: AlignItems::FlexStart,
                ..default()
            },
            BackgroundColor(Color::srgba(0.06, 0.08, 0.13, 0.96)),
            BorderColor(Color::srgb(0.88, 0.68, 0.32)),
        ))
        .with_children(|parent| {
            // Mara 96x96 framed pixel portrait
            parent
                .spawn((
                    Node {
                        width: Val::Px(104.0),
                        height: Val::Px(104.0),
                        border: UiRect::all(Val::Px(2.0)),
                        flex_shrink: 0.0,
                        ..default()
                    },
                    BorderColor(Color::srgb(0.82, 0.62, 0.28)),
                ))
                .with_children(|frame| {
                    frame.spawn((
                        ImageNode::new(asset_server.load("portraits/mara_innkeeper.png")),
                        Node {
                            width: Val::Percent(100.0),
                            height: Val::Percent(100.0),
                            ..default()
                        },
                    ));
                });

            // Dialogue text + choices column
            parent
                .spawn(Node {
                    flex_direction: FlexDirection::Column,
                    row_gap: Val::Px(7.0),
                    flex_grow: 1.0,
                    ..default()
                })
                .with_children(|col| {
                    col.spawn((
                        DialogueSpeakerText,
                        Text::new("Mara (Innkeeper)"),
                        TextFont {
                            font_size: 13.5,
                            ..default()
                        },
                        TextColor(Color::srgb(0.98, 0.78, 0.36)),
                    ));
                    col.spawn((
                        DialogueBodyText,
                        Text::new(""),
                        TextFont {
                            font_size: 13.5,
                            ..default()
                        },
                        TextColor(Color::srgb(0.92, 0.95, 0.99)),
                    ));
                    col.spawn((
                        DialogueChoicesText,
                        Text::new(""),
                        TextFont {
                            font_size: 12.5,
                            ..default()
                        },
                        TextColor(Color::srgb(0.62, 0.88, 0.98)),
                    ));
                });
        });

    // Victory Modal (centered, hidden until Spirit Lantern Relic is claimed)
    commands
        .spawn((
            VictoryModalRoot,
            Visibility::Hidden,
            Node {
                position_type: PositionType::Absolute,
                top: Val::Percent(50.0),
                left: Val::Percent(50.0),
                margin: UiRect {
                    left: Val::Px(-230.0),
                    top: Val::Px(-135.0),
                    ..default()
                },
                width: Val::Px(460.0),
                padding: UiRect::all(Val::Px(20.0)),
                border: UiRect::all(Val::Px(2.0)),
                flex_direction: FlexDirection::Column,
                align_items: AlignItems::Center,
                row_gap: Val::Px(10.0),
                ..default()
            },
            BackgroundColor(Color::srgba(0.06, 0.09, 0.15, 0.96)),
            BorderColor(Color::srgb(0.42, 0.90, 0.96)),
        ))
        .with_children(|parent| {
            parent.spawn((
                ImageNode::new(asset_server.load("portraits/relic_lantern.png")),
                Node {
                    width: Val::Px(84.0),
                    height: Val::Px(84.0),
                    ..default()
                },
            ));
            parent.spawn((
                Text::new("SPIRIT LANTERN RECLAIMED!"),
                TextFont {
                    font_size: 20.0,
                    ..default()
                },
                TextColor(Color::srgb(0.98, 0.84, 0.40)),
            ));
            parent.spawn((
                VictorySummaryText,
                Text::new(""),
                TextFont {
                    font_size: 13.0,
                    ..default()
                },
                TextColor(Color::srgb(0.88, 0.94, 0.98)),
            ));
            parent.spawn((
                Text::new("Press [R] to replay and try the alternate vault route!"),
                TextFont {
                    font_size: 12.0,
                    ..default()
                },
                TextColor(Color::srgb(0.55, 0.88, 0.96)),
            ));
        });
}

fn handle_dialogue_input(
    keys: Res<ButtonInput<KeyCode>>,
    mut state: ResMut<SanctuaryState>,
) {
    let Some(node_id) = state.active_dialogue_node.clone() else {
        return;
    };

    if keys.just_pressed(KeyCode::Escape) {
        state.active_dialogue_node = None;
        return;
    }

    let choices = state.visible_choices();
    if choices.is_empty() {
        if keys.just_pressed(KeyCode::KeyE)
            || keys.just_pressed(KeyCode::Space)
            || keys.just_pressed(KeyCode::Enter)
        {
            let next_id = state
                .dialogue
                .as_ref()
                .and_then(|d| d.nodes.iter().find(|n| n.id == node_id))
                .and_then(|n| if n.end { None } else { n.next.clone() });
            enter_dialogue_node(&mut state, next_id);
        }
        return;
    }

    // Total selectable options = visible dialogue choices + explicit "End conversation" exit option
    let total_options = choices.len() + 1;
    let end_idx = choices.len();

    if keys.just_pressed(KeyCode::ArrowUp) || keys.just_pressed(KeyCode::KeyW) {
        state.selected_choice = if state.selected_choice == 0 {
            total_options - 1
        } else {
            state.selected_choice - 1
        };
    }
    if keys.just_pressed(KeyCode::ArrowDown) || keys.just_pressed(KeyCode::KeyS) {
        state.selected_choice = (state.selected_choice + 1) % total_options;
    }

    let mut picked: Option<usize> = None;
    let num_keys = [
        KeyCode::Digit1,
        KeyCode::Digit2,
        KeyCode::Digit3,
        KeyCode::Digit4,
        KeyCode::Digit5,
    ];
    for (idx, kc) in num_keys.iter().enumerate() {
        if idx < total_options && keys.just_pressed(*kc) {
            picked = Some(idx);
        }
    }
    if keys.just_pressed(KeyCode::Enter)
        || keys.just_pressed(KeyCode::KeyE)
        || keys.just_pressed(KeyCode::Space)
    {
        picked = Some(state.selected_choice.min(total_options - 1));
    }

    if let Some(idx) = picked {
        if idx == end_idx {
            state.active_dialogue_node = None;
            state.selected_choice = 0;
            return;
        }
        let choice = &choices[idx];
        for (k, v) in &choice.effects {
            state.set_flag(k, *v);
        }
        let next = choice.next.clone();
        enter_dialogue_node(&mut state, Some(next));
    }
}

fn enter_dialogue_node(state: &mut SanctuaryState, next_id: Option<String>) {
    let Some(id) = next_id else {
        state.active_dialogue_node = None;
        return;
    };
    let effects = state
        .dialogue
        .as_ref()
        .and_then(|d| d.nodes.iter().find(|n| n.id == id))
        .map(|n| n.effects.clone())
        .unwrap_or_default();

    for (k, v) in effects {
        state.set_flag(&k, v);
        if k == "has_cellar_key" && v {
            state.banner_message = "Received Cellar Lever Key from Mara!".into();
            state.banner_timer = 3.2;
        } else if k == "knows_secret_wall" && v {
            state.banner_message = "Clue learned: Check the shimmering cracked brick on the east Nave wall!".into();
            state.banner_timer = 3.6;
        }
    }
    state.active_dialogue_node = Some(id);
    state.selected_choice = 0;
}

fn move_player_and_lantern(
    time: Res<Time>,
    keys: Res<ButtonInput<KeyCode>>,
    bridge: Res<MiseBridgeState>,
    mut state: ResMut<SanctuaryState>,
    mut player_q: Query<(&mut Transform, &mut Sprite), With<PlayerTag>>,
    mut lantern_q: Query<&mut Sprite, (With<PlayerLanternGlow>, Without<PlayerTag>)>,
    mut cam_q: Query<&mut Transform, (With<MainCamera>, Without<PlayerTag>)>,
) {
    if bridge.paused || state.active_dialogue_node.is_some() || state.has_relic {
        return;
    }

    // Shift or Q toggles/holds hooded lantern stealth mode
    if keys.just_pressed(KeyCode::KeyQ) {
        state.lantern_hooded = !state.lantern_hooded;
    }
    let hooded = state.lantern_hooded
        || keys.pressed(KeyCode::ShiftLeft)
        || keys.pressed(KeyCode::ShiftRight);

    let dt = time.delta_secs();
    if let Ok(mut glow) = lantern_q.get_single_mut() {
        let target_sz = if hooded { 72.0 } else { 158.0 };
        let target_a = if hooded { 0.16 } else { 0.34 };
        let cur_sz = glow.custom_size.map(|v| v.x).unwrap_or(155.0);
        let next_sz = cur_sz + (target_sz - cur_sz) * (dt * 9.0).min(1.0);
        glow.custom_size = Some(Vec2::splat(next_sz));
        let cur_a = glow.color.alpha();
        glow.color.set_alpha(cur_a + (target_a - cur_a) * (dt * 9.0).min(1.0));
    }

    let Ok((mut tf, mut sprite)) = player_q.get_single_mut() else {
        return;
    };

    let mut dir = Vec2::ZERO;
    if keys.pressed(KeyCode::KeyW) || keys.pressed(KeyCode::ArrowUp) {
        dir.y += 1.0;
    }
    if keys.pressed(KeyCode::KeyS) || keys.pressed(KeyCode::ArrowDown) {
        dir.y -= 1.0;
    }
    if keys.pressed(KeyCode::KeyA) || keys.pressed(KeyCode::ArrowLeft) {
        dir.x -= 1.0;
        sprite.flip_x = true;
    }
    if keys.pressed(KeyCode::KeyD) || keys.pressed(KeyCode::ArrowRight) {
        dir.x += 1.0;
        sprite.flip_x = false;
    }

    let speed = if hooded { 118.0 } else { 172.0 };
    if dir != Vec2::ZERO {
        state.walk_phase += dt * if hooded { 7.5 } else { 11.5 };
        let delta = dir.normalize() * speed * dt;
        let next_x = (tf.translation.x + delta.x).clamp(-348.0, 344.0);
        let lp_x = from_world(Vec2::new(next_x, tf.translation.y));
        if !collides_in_level_space(
            &state.level,
            state.gate_open,
            state.secret_wall_open,
            lp_x.x,
            lp_x.y,
            10.5,
        ) {
            tf.translation.x = next_x;
        }
        let next_y = (tf.translation.y + delta.y).clamp(-138.0, 142.0);
        let lp_y = from_world(Vec2::new(tf.translation.x, next_y));
        if !collides_in_level_space(
            &state.level,
            state.gate_open,
            state.secret_wall_open,
            lp_y.x,
            lp_y.y,
            10.5,
        ) {
            tf.translation.y = next_y;
        }
        tf.scale = Vec3::new(1.0, 1.0 + state.walk_phase.sin().abs() * 0.06, 1.0);
    } else {
        tf.scale = Vec3::ONE;
    }

    // Gentle camera tracking keeping the full 3-room sanctuary comfortably framed
    if let Ok(mut cam_tf) = cam_q.get_single_mut() {
        let target_x = (tf.translation.x * 0.24).clamp(-64.0, 64.0);
        let target_y = (tf.translation.y * 0.14).clamp(-24.0, 24.0);
        cam_tf.translation.x += (target_x - cam_tf.translation.x) * (dt * 5.0).min(1.0);
        cam_tf.translation.y += (target_y - cam_tf.translation.y) * (dt * 5.0).min(1.0);
    }
}

fn update_guards_and_stealth(
    time: Res<Time>,
    keys: Res<ButtonInput<KeyCode>>,
    bridge: Res<MiseBridgeState>,
    mut state: ResMut<SanctuaryState>,
    mut player_q: Query<&mut Transform, With<PlayerTag>>,
    mut guard_q: Query<(&mut Transform, &mut GuardPatrol), Without<PlayerTag>>,
    mut cone_q: Query<(&mut Transform, &mut Sprite), (With<GuardVisionCone>, Without<PlayerTag>, Without<GuardPatrol>)>,
    mut badge_q: Query<&mut Text2d, With<GuardAlertBadge>>,
) {
    if bridge.paused || state.active_dialogue_node.is_some() || state.has_relic {
        return;
    }
    let dt = time.delta_secs();
    if state.alert_flash_timer > 0.0 {
        state.alert_flash_timer = (state.alert_flash_timer - dt).max(0.0);
    }
    if state.banner_timer > 0.0 {
        state.banner_timer = (state.banner_timer - dt).max(0.0);
    }

    let hooded = state.lantern_hooded
        || keys.pressed(KeyCode::ShiftLeft)
        || keys.pressed(KeyCode::ShiftRight);
    let detect_range = if hooded { 74.0 } else { 126.0 };

    let Ok(mut ptf) = player_q.get_single_mut() else {
        return;
    };
    let player_pos = ptf.translation.truncate();
    let mut in_sight = false;
    let mut patrol_dir = 1.0_f32;

    for (mut gtf, mut patrol) in &mut guard_q {
        if patrol.pause_timer > 0.0 {
            patrol.pause_timer -= dt;
        } else {
            gtf.translation.y += patrol.dir * 48.0 * dt;
            if (gtf.translation.y - patrol.base_y).abs() > 74.0 {
                gtf.translation.y = patrol.base_y + patrol.dir.signum() * 74.0;
                patrol.dir *= -1.0;
                patrol.pause_timer = 0.65;
            }
        }
        patrol_dir = patrol.dir;

        // Check if player is in Outer Nave & inside guard's directional sight cone
        let gp = gtf.translation.truncate();
        let to_player = player_pos - gp;
        let dist = to_player.length();
        let facing = Vec2::new(0.0, patrol.dir.signum());
        let p_level = from_world(player_pos);
        let in_nave = p_level.x > 256.0 && p_level.x < 504.0;

        if in_nave && dist < detect_range && dist > 1.0 {
            let cos_ang = to_player.normalize().dot(facing);
            if cos_ang > 0.80 || dist < 24.0 {
                in_sight = true;
            }
        }
    }

    if in_sight && !bridge.god_mode {
        state.detection_meter = (state.detection_meter + dt * 1.85).min(1.0);
    } else {
        state.detection_meter = (state.detection_meter - dt * 1.1).max(0.0);
    }

    for (mut ctf, mut cspr) in &mut cone_q {
        if patrol_dir >= 0.0 {
            ctf.translation = Vec3::new(0.0, 60.0, -1.2);
            ctf.rotation = Quat::IDENTITY;
        } else {
            ctf.translation = Vec3::new(0.0, -60.0, -1.2);
            ctf.rotation = Quat::from_rotation_z(std::f32::consts::PI);
        }
        let alert = state.detection_meter;
        cspr.color = Color::srgba(1.0, 0.74 - alert * 0.52, 0.28 - alert * 0.18, 0.30 + alert * 0.34);
    }

    for mut badge in &mut badge_q {
        if state.detection_meter > 0.65 {
            badge.0 = "!!".into();
        } else if state.detection_meter > 0.15 {
            badge.0 = "?".into();
        } else {
            badge.0 = String::new();
        }
    }

    if state.detection_meter >= 1.0 {
        state.detection_meter = 0.0;
        state.set_flag("alerted_guards", true);
        state.alert_flash_timer = 0.9;
        let respawn = to_world(state.level.player_spawn.x + 28.0, state.level.player_spawn.y);
        ptf.translation.x = respawn.x;
        ptf.translation.y = respawn.y;
        state.banner_message =
            "Spotted by the Sanctuary Guard! Hold [Shift] to hood your lantern, or [R] to retry undetected.".into();
        state.banner_timer = 4.2;
    }
}

fn process_live_commands(
    mut bridge: ResMut<MiseBridgeState>,
    mut state: ResMut<SanctuaryState>,
    mut guard_q: Query<(&mut Transform, &mut GuardPatrol), Without<PlayerTag>>,
    mut player_q: Query<&mut Transform, With<PlayerTag>>,
    mut gizmos: Gizmos,
) {
    let cmds = bridge.drain_commands();
    let player_pos = player_q.get_single().ok().map(|t| t.translation.truncate());
    for cmd in cmds {
        match cmd.method.as_str() {
            "mise/set_debug" => {
                if let Some(p) = cmd.params.get("paused").and_then(|v| v.as_bool()) {
                    bridge.paused = p;
                }
                if let Some(g) = cmd.params.get("show_gizmos").and_then(|v| v.as_bool()) {
                    bridge.show_gizmos = g;
                }
                if let Some(gm) = cmd.params.get("god_mode").and_then(|v| v.as_bool()) {
                    bridge.god_mode = gm;
                }
                state.banner_message = if bridge.paused {
                    "Paused via Mise Maker".into()
                } else if bridge.god_mode {
                    "Invincible (stealth cloak) ON".into()
                } else if bridge.show_gizmos {
                    "Debug overlays ON".into()
                } else {
                    "Live debug updated".into()
                };
                state.banner_timer = 2.2;
                bridge.push_live_state(player_pos);
            }
            "mise/step_frame" => {
                bridge.paused = true;
                let n = cmd.params.get("frames").and_then(|v| v.as_u64()).unwrap_or(1) as u32;
                bridge.step_frames = bridge.step_frames.saturating_add(n.max(1));
                bridge.push_live_state(player_pos);
            }
            "mise/refill_vitals" => {
                state.detection_meter = 0.0;
                state.alert_flash_timer = 0.0;
                state.banner_message = "Detection meter cleared!".into();
                state.banner_timer = 2.0;
            }
            "mise/respawn_enemies" => {
                for (mut gtf, mut patrol) in &mut guard_q {
                    gtf.translation.y = patrol.base_y;
                    patrol.dir = 1.0;
                    patrol.pause_timer = 0.0;
                }
                state.detection_meter = 0.0;
                state.banner_message = "Sanctuary Guard reset".into();
                state.banner_timer = 2.0;
            }
            "mise/reload_data" => {
                if let Ok(reloaded) = load_sanctuary_level() {
                    state.level = reloaded;
                    state.banner_message = "Reloaded sanctuary.json".into();
                    state.banner_timer = 2.0;
                }
            }
            "mise/teleport_player" => {
                if let Ok(mut ptf) = player_q.get_single_mut() {
                    let pos = cmd.params.get("position").and_then(|v| v.as_array());
                    let x = pos.and_then(|a| a.first()).and_then(|v| v.as_f64()).or_else(|| cmd.params.get("x").and_then(|v| v.as_f64()));
                    let y = pos.and_then(|a| a.get(1)).and_then(|v| v.as_f64()).or_else(|| cmd.params.get("y").and_then(|v| v.as_f64()));
                    if let (Some(nx), Some(ny)) = (x, y) {
                        ptf.translation.x = nx as f32 - 384.0;
                        ptf.translation.y = 240.0 - ny as f32;
                        state.banner_message = format!("Teleported ({:.0}, {:.0})", nx, ny);
                        state.banner_timer = 2.0;
                    }
                }
            }
            "mise/jump_to" => {
                let cp = cmd.params.get("checkpoint").and_then(|v| v.as_str()).unwrap_or("");
                if let Ok(mut ptf) = player_q.get_single_mut() {
                    match cp {
                        "sanctuary_entry" => {
                            ptf.translation.x = -260.0;
                            ptf.translation.y = 0.0;
                            state.detection_meter = 0.0;
                        }
                        "guard_corridor" => {
                            ptf.translation.x = 0.0;
                            ptf.translation.y = 20.0;
                        }
                        "high_alert" => {
                            state.detection_meter = 0.85;
                            state.alert_flash_timer = 1.0;
                        }
                        _ => {}
                    }
                    if let Some(pos) = cmd.params.get("position").and_then(|v| v.as_array()) {
                        if let (Some(nx), Some(ny)) = (pos.first().and_then(|v| v.as_f64()), pos.get(1).and_then(|v| v.as_f64())) {
                            ptf.translation.x = nx as f32 - 384.0;
                            ptf.translation.y = 240.0 - ny as f32;
                        }
                    }
                }
                bridge.paused = false;
                let label = cmd.params.get("label").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(if cp.is_empty() { "Verify target" } else { cp });
                state.banner_message = format!("Verify Jump: {label}");
                state.banner_timer = 2.4;
                bridge.push_live_state(player_pos);
            }
            _ => {}
        }
    }

    if bridge.show_gizmos {
        if let Some(pp) = player_pos {
            gizmos.circle_2d(pp, state.level.player_radius + 4.0, Color::srgb(0.96, 0.77, 0.19));
        }
        for (gtf, _) in &guard_q {
            gizmos.circle_2d(gtf.translation.truncate(), 74.0, Color::srgba(0.31, 0.80, 0.77, 0.7));
        }
    }
}

fn update_world_anim(
    time: Res<Time>,
    bridge: Res<MiseBridgeState>,
    state: Res<SanctuaryState>,
    mut torch_q: Query<(&mut Sprite, &TorchGlow)>,
    mut pickup_q: Query<(&mut Transform, &PickupEntity)>,
    mut gate_q: Query<(&mut Transform, &mut Visibility, &GateEntity), (Without<PickupEntity>, Without<SecretWallVisual>)>,
    mut lever_q: Query<(&mut Transform, &mut Sprite), (With<LeverHandle>, Without<TorchGlow>, Without<PickupEntity>, Without<GateEntity>)>,
    mut glint_q: Query<&mut Sprite, (With<SecretWallGlint>, Without<TorchGlow>, Without<LeverHandle>)>,
    mut secret_vis_q: Query<&mut Visibility, (With<SecretWallVisual>, Without<GateEntity>)>,
    mut mote_q: Query<(&mut Transform, &DustMote), (Without<PickupEntity>, Without<GateEntity>, Without<LeverHandle>)>,
) {
    if bridge.paused {
        return;
    }
    let t = time.elapsed_secs();
    let dt = time.delta_secs();

    for (mut sprite, glow) in &mut torch_q {
        let flicker = (t * glow.hz).sin() * 0.045 + (t * glow.hz * 1.73).cos() * 0.025;
        sprite
            .color
            .set_alpha((glow.base_alpha + flicker).clamp(0.14, 0.48));
        let sz = glow.base_size + (t * glow.hz * 0.8).sin() * 6.0;
        sprite.custom_size = Some(Vec2::splat(sz));
    }

    for (mut tf, pk) in &mut pickup_q {
        tf.translation.y = pk.base_y + (t * 2.8).sin() * 3.5;
    }

    // Smooth portcullis retract animation cleanly inside the doorway (never overlapping upper wall!)
    for (mut gtf, mut gvis, gate) in &mut gate_q {
        let target_scale_y = if state.gate_open { 0.02 } else { 1.0 };
        gtf.scale.y += (target_scale_y - gtf.scale.y) * (dt * 9.0).min(1.0);
        // Anchor retraction cleanly toward the top stone jamb of the doorway
        gtf.translation.y = gate.closed_y + (1.0 - gtf.scale.y) * 30.0;
        *gvis = if state.gate_open && gtf.scale.y < 0.08 {
            Visibility::Hidden
        } else {
            Visibility::Visible
        };
    }

    // Lever handle pivot + emerald active glow
    for (mut ltf, mut lspr) in &mut lever_q {
        let target_rot = if state.gate_open { -0.45 } else { 0.38 };
        ltf.rotation = ltf
            .rotation
            .slerp(Quat::from_rotation_z(target_rot), (dt * 9.0).min(1.0));
        lspr.color = if state.gate_open {
            Color::srgb(0.32, 0.90, 0.54)
        } else if state.flag("has_cellar_key") {
            Color::srgb(0.98, 0.84, 0.30)
        } else {
            Color::srgb(0.76, 0.56, 0.34)
        };
    }

    // Shimmering cracked mortar glint once Mara grants knows_secret_wall (and hides when opened!)
    let knows_secret = state.flag("knows_secret_wall");
    for mut gspr in &mut glint_q {
        if state.secret_wall_open {
            gspr.color.set_alpha(0.0);
        } else if knows_secret {
            let pulse = 0.35 + 0.30 * (t * 4.2).sin().abs();
            gspr.color.set_alpha(pulse);
        } else {
            gspr.color.set_alpha(0.06);
        }
    }
    for mut vis in &mut secret_vis_q {
        *vis = if state.secret_wall_open {
            Visibility::Hidden
        } else {
            Visibility::Visible
        };
    }

    for (mut mtf, mote) in &mut mote_q {
        mtf.translation.x = mote.base_x + (t * mote.speed + mote.phase).sin() * 8.0;
        mtf.translation.y = mote.base_y + (t * mote.speed * 0.7 + mote.phase).cos() * 6.0;
    }
}

fn handle_interact_and_reload(
    mut commands: Commands,
    keys: Res<ButtonInput<KeyCode>>,
    asset_server: Res<AssetServer>,
    proc_tex: Res<ProceduralTextures>,
    mut state: ResMut<SanctuaryState>,
    world_q: Query<Entity, With<WorldEntity>>,
    player_q: Query<&Transform, With<PlayerTag>>,
    pickup_q: Query<(Entity, &Transform, &PickupEntity)>,
) {
    if keys.just_pressed(KeyCode::KeyR) {
        if let Ok(reloaded) = load_level(&PathBuf::from(".")) {
            for ent in &world_q {
                commands.entity(ent).despawn_recursive();
            }
            state.level = reloaded;
            state.dialogue = load_dialogue(&PathBuf::from(".")).ok();
            state.flags.clear();
            state.gate_open = false;
            state.secret_wall_open = false;
            state.has_signet = false;
            state.has_relic = false;
            state.victory_route.clear();
            state.detection_meter = 0.0;
            state.alert_flash_timer = 0.0;
            state.active_dialogue_node = None;
            state.selected_choice = 0;
            state.banner_message = "Sanctuary reset & reloaded from disk.".into();
            state.banner_timer = 2.4;
            spawn_level_geometry(&mut commands, &asset_server, &proc_tex, &state.level);
        }
        return;
    }

    if state.active_dialogue_node.is_some() || state.has_relic {
        return;
    }

    if !keys.just_pressed(KeyCode::KeyE) && !keys.just_pressed(KeyCode::Space) {
        return;
    }

    let Ok(ptf) = player_q.get_single() else {
        return;
    };
    let p = ptf.translation.truncate();

    // 1. Talk to NPC (Mara) from data/levels/sanctuary.json
    if let Some((_, npc_w)) = primary_npc_world_pos(&state.level) {
        if p.distance(npc_w) < 56.0 {
            let start = state
                .dialogue
                .as_ref()
                .map(|d| d.start.clone())
                .unwrap_or_else(|| "greeting".into());
            enter_dialogue_node(&mut state, Some(start));
            return;
        }
    }

    // 2. Pickups (Warden's Signet / Spirit Lantern Relic)
    for (ent, tf, pk) in &pickup_q {
        if p.distance(tf.translation.truncate()) < 44.0 {
            if pk.id == "warden_signet" {
                state.has_signet = true;
                state.set_flag("has_signet", true);
                state.banner_message = "Found Warden's Signet! Return to Mara in the Hearth.".into();
                state.banner_timer = 3.5;
            } else if pk.id == "spirit_lantern_relic" {
                state.has_relic = true;
                state.victory_route = if state.secret_wall_open && !state.gate_open {
                    "Whisper of the Cracked Stone".into()
                } else {
                    "Council's Trust".into()
                };
            }
            commands.spawn((
                AudioPlayer::new(asset_server.load("audio/pickup_signet.ogg")),
                PlaybackSettings::DESPAWN.with_volume(Volume::new(0.65)),
            ));
            commands.entity(ent).despawn_recursive();
            return;
        }
    }

    // 3. Sanctuary Lever OR Iron Vault Gate itself (opens Iron Vault Gate with Mara's Cellar Key)
    let near_lever = state
        .level
        .gates
        .iter()
        .any(|g| p.distance(to_world(g.lever_x, g.lever_y)) < 48.0);
    let near_gate = state.level.gates.iter().any(|g| {
        p.distance(to_world(g.x + g.width * 0.5, g.y + g.height * 0.5)) < 48.0
    });
    if near_lever || near_gate {
        if state.flag("has_cellar_key") || state.gate_open {
            state.gate_open = !state.gate_open;
            commands.spawn((
                AudioPlayer::new(asset_server.load("audio/door_unlock.ogg")),
                PlaybackSettings::DESPAWN.with_volume(Volume::new(0.75)),
            ));
            state.banner_message = if state.gate_open {
                "The Iron Vault Gate retracts open! Claim the Spirit Lantern inside.".into()
            } else {
                "Iron Vault Gate sealed.".into()
            };
            state.banner_timer = 3.2;
        } else {
            state.banner_message = if near_gate {
                "Iron Vault Gate is sealed! Bring the Warden's Signet to Mara for the Cellar Key.".into()
            } else {
                "Lever locked! Bring the Warden's Signet to Mara for the Cellar Key.".into()
            };
            state.banner_timer = 3.4;
        }
        return;
    }

    // 4. Secret Cracked East Wall
    if !state.secret_wall_open {
        let near_secret = state.level.secret_walls.iter().any(|sw| {
            p.distance(to_world(sw.x + sw.width * 0.5, sw.y + sw.height * 0.5)) < 44.0
        });
        if near_secret {
            if state.flag("knows_secret_wall") {
                state.secret_wall_open = true;
                commands.spawn((
                    AudioPlayer::new(asset_server.load("audio/door_unlock.ogg")),
                    PlaybackSettings::DESPAWN.with_volume(Volume::new(0.75)),
                ));
                state.banner_message =
                    "Loose mortar crumbles away - secret passage into the Vault opened!".into();
                state.banner_timer = 3.6;
            } else {
                state.banner_message =
                    "The brickwork feels unusually hollow... Ask Mara quietly while undetected!".into();
                state.banner_timer = 3.4;
            }
        }
    }
}

fn update_world_prompt_and_hud(
    keys: Res<ButtonInput<KeyCode>>,
    bridge: Res<MiseBridgeState>,
    mut state: ResMut<SanctuaryState>,
    player_q: Query<&Transform, With<PlayerTag>>,
    pickup_q: Query<(&Transform, &PickupEntity)>,
    cam_q: Query<(&Camera, &GlobalTransform), With<MainCamera>>,
    mut obj_q: Query<&mut Text, (With<ObjectiveHudText>, Without<StatusHudText>, Without<ToastBannerText>, Without<WorldPromptText>)>,
    mut status_q: Query<&mut Text, (With<StatusHudText>, Without<ObjectiveHudText>, Without<ToastBannerText>, Without<WorldPromptText>)>,
    mut toast_node_q: Query<&mut Visibility, (With<ToastBannerNode>, Without<WorldPromptNode>)>,
    mut toast_txt_q: Query<&mut Text, (With<ToastBannerText>, Without<ObjectiveHudText>, Without<StatusHudText>, Without<WorldPromptText>)>,
    mut prompt_node_q: Query<(&mut Visibility, &mut Node), (With<WorldPromptNode>, Without<ToastBannerNode>)>,
    mut prompt_txt_q: Query<&mut Text, (With<WorldPromptText>, Without<ObjectiveHudText>, Without<StatusHudText>, Without<ToastBannerText>)>,
    mut alert_q: Query<&mut BorderColor, With<AlertVignetteNode>>,
) {
    // Compute nearest contextual world prompt
    state.prompt_text.clear();
    state.prompt_world_pos = None;
    if state.active_dialogue_node.is_none() && !state.has_relic {
        if let Ok(ptf) = player_q.get_single() {
            let p = ptf.translation.truncate();
            if let Some((npc_name, npc_w)) = primary_npc_world_pos(&state.level) {
                if p.distance(npc_w) < 56.0 {
                    state.prompt_text = format!("[E] Talk to {npc_name}");
                    state.prompt_world_pos = Some(npc_w + Vec2::new(0.0, 32.0));
                }
            }
            if state.prompt_world_pos.is_none() {
                for (tf, pk) in &pickup_q {
                    let wp = tf.translation.truncate();
                    if p.distance(wp) < 46.0 {
                        state.prompt_text = if pk.id == "warden_signet" {
                            "[E] Take Warden's Signet".into()
                        } else {
                            "[E] Claim Spirit Lantern Relic".into()
                        };
                        state.prompt_world_pos = Some(wp + Vec2::new(0.0, 28.0));
                        break;
                    }
                }
            }
            if state.prompt_world_pos.is_none() {
                for g in &state.level.gates {
                    let lw = to_world(g.lever_x, g.lever_y);
                    let gw = to_world(g.x + g.width * 0.5, g.y + g.height * 0.5);
                    if p.distance(lw) < 48.0 {
                        state.prompt_text = if state.gate_open {
                            "[E] Close Iron Gate".into()
                        } else if state.flag("has_cellar_key") {
                            "[E] Pull Lever - Open Iron Gate".into()
                        } else {
                            "[E] Locked Lever (Needs Mara's Key)".into()
                        };
                        state.prompt_world_pos = Some(lw + Vec2::new(0.0, 24.0));
                        break;
                    } else if p.distance(gw) < 48.0 && !state.gate_open {
                        state.prompt_text = if state.flag("has_cellar_key") {
                            "[E] Unlock Iron Vault Gate".into()
                        } else {
                            "[E] Sealed Gate (Needs Mara's Key)".into()
                        };
                        state.prompt_world_pos = Some(gw + Vec2::new(0.0, 36.0));
                        break;
                    }
                }
            }
            if state.prompt_world_pos.is_none() && !state.secret_wall_open {
                for sw in &state.level.secret_walls {
                    let sw_pos = to_world(sw.x + sw.width * 0.5, sw.y + sw.height * 0.5);
                    if p.distance(sw_pos) < 46.0 {
                        state.prompt_text = if state.flag("knows_secret_wall") {
                            "[E] Pry Loose Cracked Wall".into()
                        } else {
                            "[E] Inspect Cracked Mortar".into()
                        };
                        state.prompt_world_pos = Some(sw_pos + Vec2::new(0.0, 30.0));
                        break;
                    }
                }
            }
        }
    }

    if let Ok(mut text) = obj_q.get_single_mut() {
        text.0 = state.current_objective();
    }

    if let Ok(mut text) = status_q.get_single_mut() {
        let hooded = state.lantern_hooded
            || keys.pressed(KeyCode::ShiftLeft)
            || keys.pressed(KeyCode::ShiftRight);
        let pause_tag = if bridge.paused { "  |  PAUSED" } else { "" };
        text.0 = format!(
            "Signet: {}  |  Key: {}  |  Stealth: {}  |  Lantern: {}{}",
            if state.has_signet { "Held" } else { "-" },
            if state.flag("has_cellar_key") { "Held" } else { "-" },
            if state.flag("alerted_guards") { "Alerted" } else { "Quiet" },
            if hooded { "Hooded" } else { "Bright" },
            pause_tag,
        );
    }

    let toast_msg = if !bridge.last_toast.is_empty() && state.banner_timer <= 0.0 {
        bridge.last_toast.clone()
    } else if state.banner_timer > 0.0 {
        state.banner_message.clone()
    } else {
        String::new()
    };
    if let Ok(mut vis) = toast_node_q.get_single_mut() {
        *vis = if toast_msg.is_empty() {
            Visibility::Hidden
        } else {
            Visibility::Visible
        };
    }
    if let Ok(mut txt) = toast_txt_q.get_single_mut() {
        txt.0 = toast_msg;
    }

    if let (Ok((mut vis, mut node)), Ok(mut ptxt), Ok((cam, cam_gt))) = (
        prompt_node_q.get_single_mut(),
        prompt_txt_q.get_single_mut(),
        cam_q.get_single(),
    ) {
        if let Some(wp) = state.prompt_world_pos {
            if let Ok(vp) = cam.world_to_viewport(cam_gt, wp.extend(0.0)) {
                *vis = Visibility::Visible;
                node.left = Val::Px((vp.x - 85.0).max(12.0));
                node.top = Val::Px((vp.y - 28.0).max(66.0));
                ptxt.0 = state.prompt_text.clone();
            } else {
                *vis = Visibility::Hidden;
            }
        } else {
            *vis = Visibility::Hidden;
        }
    }

    if let Ok(mut border) = alert_q.get_single_mut() {
        let a = (state.alert_flash_timer * 0.85).max(state.detection_meter * 0.65);
        *border = BorderColor(Color::srgba(0.96, 0.24, 0.22, a.clamp(0.0, 0.85)));
    }
}

fn update_dialogue_and_victory_ui(
    state: Res<SanctuaryState>,
    mut dlg_root_q: Query<&mut Visibility, (With<DialoguePanelRoot>, Without<VictoryModalRoot>)>,
    mut dlg_spk_q: Query<&mut Text, (With<DialogueSpeakerText>, Without<DialogueBodyText>, Without<DialogueChoicesText>, Without<VictorySummaryText>)>,
    mut dlg_body_q: Query<&mut Text, (With<DialogueBodyText>, Without<DialogueSpeakerText>, Without<DialogueChoicesText>, Without<VictorySummaryText>)>,
    mut dlg_ch_q: Query<&mut Text, (With<DialogueChoicesText>, Without<DialogueSpeakerText>, Without<DialogueBodyText>, Without<VictorySummaryText>)>,
    mut vic_root_q: Query<&mut Visibility, (With<VictoryModalRoot>, Without<DialoguePanelRoot>)>,
    mut vic_txt_q: Query<&mut Text, (With<VictorySummaryText>, Without<DialogueSpeakerText>, Without<DialogueBodyText>, Without<DialogueChoicesText>)>,
) {
    if let Ok(mut dvis) = dlg_root_q.get_single_mut() {
        if let Some(node_id) = &state.active_dialogue_node {
            *dvis = Visibility::Visible;
            if let Some(node) = state
                .dialogue
                .as_ref()
                .and_then(|d| d.nodes.iter().find(|n| &n.id == node_id))
            {
                if let Ok(mut spk) = dlg_spk_q.get_single_mut() {
                    spk.0 = node.speaker.clone();
                }
                if let Ok(mut body) = dlg_body_q.get_single_mut() {
                    body.0 = format!("\"{}\"", node.text);
                }
                if let Ok(mut ch_txt) = dlg_ch_q.get_single_mut() {
                    let choices = state.visible_choices();
                    if choices.is_empty() {
                        ch_txt.0 = "[E / Space / Esc] End conversation".into();
                    } else {
                        let mut lines: Vec<String> = choices
                            .iter()
                            .enumerate()
                            .map(|(i, c)| {
                                let marker = if i == state.selected_choice { ">" } else { " " };
                                let badge = match c.condition.as_deref() {
                                    Some("has_signet") => " [Signet]",
                                    Some("!alerted_guards") => " [Stealth]",
                                    _ => "",
                                };
                                format!("{marker} [{}] {}{badge}", i + 1, c.text)
                            })
                            .collect();
                        let end_idx = choices.len();
                        let end_marker = if state.selected_choice == end_idx { ">" } else { " " };
                        lines.push(format!("{end_marker} [{}] End conversation (Esc)", end_idx + 1));
                        ch_txt.0 = format!(
                            "{}\n(Keys 1-{} or Up/Down + Enter)",
                            lines.join("\n"),
                            end_idx + 1
                        );
                    }
                }
            }
        } else {
            *dvis = Visibility::Hidden;
        }
    }

    if let Ok(mut vvis) = vic_root_q.get_single_mut() {
        *vvis = if state.has_relic {
            Visibility::Visible
        } else {
            Visibility::Hidden
        };
    }
    if state.has_relic {
        if let Ok(mut vtxt) = vic_txt_q.get_single_mut() {
            let stealth_str = if state.flag("alerted_guards") {
                "Guards Alerted"
            } else {
                "Ghost - Never Detected"
            };
            vtxt.0 = format!(
                "Route Completed: {}\nStealth Rating: {}",
                state.victory_route, stealth_str
            );
        }
    }
}
