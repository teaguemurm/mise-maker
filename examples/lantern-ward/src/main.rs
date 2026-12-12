mod level_data;
mod mise_bridge;

use bevy::prelude::*;
use level_data::{load_dialogue, load_level, LevelDef};
use mise_bridge::{MiseBridgePlugin, MiseBridgeState, PlayerTag};
use std::path::PathBuf;

#[derive(Resource)]
struct SanctuaryState {
    level: LevelDef,
    gate_open: bool,
    has_signet: bool,
    has_relic: bool,
    dialogue_line: String,
}

#[derive(Component)]
struct WorldEntity;

#[derive(Component)]
struct GateEntity;

#[derive(Component)]
struct GuardPatrol {
    base_y: f32,
    dir: f32,
}

#[derive(Component)]
struct TorchGlow {
    base_alpha: f32,
    hz: f32,
}

#[derive(Component)]
struct PickupEntity {
    id: String,
}

#[derive(Component)]
struct HudText;

fn to_world(x: f32, y: f32) -> Vec2 {
    Vec2::new(x - 384.0, 240.0 - y)
}

fn from_world(p: Vec2) -> Vec2 {
    Vec2::new(p.x + 384.0, 240.0 - p.y)
}

fn rect_overlaps_circle_aabb(px: f32, py: f32, r: f32, rx: f32, ry: f32, rw: f32, rh: f32) -> bool {
    px + r > rx && px - r < rx + rw && py + r > ry && py - r < ry + rh
}

fn collides_with_level(level: &LevelDef, gate_open: bool, world_pos: Vec2) -> bool {
    let lp = from_world(world_pos);
    let r = 11.0;
    for wall in &level.walls {
        if rect_overlaps_circle_aabb(lp.x, lp.y, r, wall.x, wall.y, wall.width, wall.height) {
            return true;
        }
    }
    if !gate_open {
        for gate in &level.gates {
            if rect_overlaps_circle_aabb(lp.x, lp.y, r, gate.x, gate.y, gate.width, gate.height) {
                return true;
            }
        }
    }
    false
}

fn main() {
    let capture_views_mode = std::env::args().any(|a| a == "--capture-views");
    let root = PathBuf::from(".");
    let level = load_level(&root).expect("Failed to load data/levels/sanctuary.json");
    let dialogue = load_dialogue(&root).ok();
    let intro_line = dialogue
        .and_then(|d| d.nodes.into_iter().find(|n| n.id == d.start))
        .map(|n| format!("{}: \"{}\"", n.speaker, n.text))
        .unwrap_or_else(|| "Explore the Sanctuary — WASD Move · E Interact · R Reload · \\ Capture".into());

    App::new()
        .insert_resource(ClearColor(Color::srgb(0.06, 0.08, 0.12)))
        .insert_resource(SanctuaryState {
            level,
            gate_open: false,
            has_signet: false,
            has_relic: false,
            dialogue_line: intro_line,
        })
        .add_plugins(DefaultPlugins.set(WindowPlugin {
            primary_window: Some(Window {
                title: "Lantern Ward (Rust + Bevy) — WASD Move · E Interact · R Reload · \\ Capture".into(),
                resolution: (960.0_f32, 540.0_f32).into(),
                ..default()
            }),
            ..default()
        }))
        .add_plugins(MiseBridgePlugin { capture_views_mode })
        .add_systems(Startup, setup_scene)
        .add_systems(Update, (move_player, update_world_anim, handle_interact_and_reload, update_hud))
        .run();
}

fn spawn_level_geometry(commands: &mut Commands, asset_server: &AssetServer, level: &LevelDef) {
    // Rooms
    for room in &level.rooms {
        let center = to_world(room.x + room.width * 0.5, room.y + room.height * 0.5);
        let tint = Color::srgb(
            room.ambient_tint[0] * 0.32,
            room.ambient_tint[1] * 0.32,
            room.ambient_tint[2] * 0.36,
        );
        commands.spawn((
            WorldEntity,
            Sprite {
                color: tint,
                custom_size: Some(Vec2::new(room.width, room.height)),
                ..default()
            },
            Transform::from_xyz(center.x, center.y, 0.0),
        ));
    }

    // Walls
    for wall in &level.walls {
        let center = to_world(wall.x + wall.width * 0.5, wall.y + wall.height * 0.5);
        commands.spawn((
            WorldEntity,
            Sprite {
                color: Color::srgb(0.32, 0.36, 0.45),
                custom_size: Some(Vec2::new(wall.width, wall.height)),
                ..default()
            },
            Transform::from_xyz(center.x, center.y, 2.0),
        ));
    }

    // Gates & levers
    for gate in &level.gates {
        let center = to_world(gate.x + gate.width * 0.5, gate.y + gate.height * 0.5);
        commands.spawn((
            WorldEntity,
            GateEntity,
            Sprite {
                color: Color::srgb(0.75, 0.42, 0.25),
                custom_size: Some(Vec2::new(gate.width, gate.height)),
                ..default()
            },
            Transform::from_xyz(center.x, center.y, 3.0),
        ));
        let lever = to_world(gate.lever_x, gate.lever_y);
        commands.spawn((
            WorldEntity,
            Sprite {
                color: Color::srgb(0.95, 0.72, 0.25),
                custom_size: Some(Vec2::splat(14.0)),
                ..default()
            },
            Transform::from_xyz(lever.x, lever.y, 3.0),
        ));
    }

    // Secret walls
    for sw in &level.secret_walls {
        let center = to_world(sw.x + sw.width * 0.5, sw.y + sw.height * 0.5);
        commands.spawn((
            WorldEntity,
            Sprite {
                color: Color::srgb(0.42, 0.38, 0.52),
                custom_size: Some(Vec2::new(sw.width, sw.height)),
                ..default()
            },
            Transform::from_xyz(center.x, center.y, 2.5),
        ));
    }

    // Torches
    for torch in &level.torches {
        let p = to_world(torch.x, torch.y);
        commands.spawn((
            WorldEntity,
            TorchGlow {
                base_alpha: 0.28,
                hz: torch.flicker_hz,
            },
            Sprite {
                color: Color::srgba(torch.color[0], torch.color[1], torch.color[2], 0.28),
                custom_size: Some(Vec2::splat(72.0)),
                ..default()
            },
            Transform::from_xyz(p.x, p.y, 1.0),
        ));
    }

    // Mara NPC in Hearth Room
    let mara_pos = to_world(160.0, 210.0);
    commands.spawn((
        WorldEntity,
        Sprite {
            image: asset_server.load("textures/mara_sprite.png"),
            custom_size: Some(Vec2::splat(28.0)),
            ..default()
        },
        Transform::from_xyz(mara_pos.x, mara_pos.y, 4.0),
    ));

    // Patrol Guards
    for sp in &level.spawns {
        let p = to_world(sp.x, sp.y);
        commands.spawn((
            WorldEntity,
            GuardPatrol { base_y: p.y, dir: 1.0 },
            Sprite {
                image: asset_server.load("textures/guard.png"),
                custom_size: Some(Vec2::splat(28.0)),
                ..default()
            },
            Transform::from_xyz(p.x, p.y, 4.0),
        ));
    }

    // Pickups
    for pk in &level.pickups {
        let p = to_world(pk.x, pk.y);
        let sprite = if !pk.icon_texture.is_empty() {
            Sprite {
                image: asset_server.load(pk.icon_texture.clone()),
                custom_size: Some(Vec2::splat(24.0)),
                ..default()
            }
        } else {
            Sprite {
                color: Color::srgb(0.95, 0.85, 0.3),
                custom_size: Some(Vec2::splat(18.0)),
                ..default()
            }
        };
        commands.spawn((
            WorldEntity,
            PickupEntity { id: pk.id.clone() },
            sprite,
            Transform::from_xyz(p.x, p.y, 4.0),
        ));
    }

    // Player Explorer
    let spawn = to_world(level.player_spawn.x, level.player_spawn.y);
    commands.spawn((
        WorldEntity,
        PlayerTag,
        Sprite {
            image: asset_server.load("textures/explorer.png"),
            custom_size: Some(Vec2::splat(28.0)),
            ..default()
        },
        Transform::from_xyz(spawn.x, spawn.y, 5.0),
    ));
}

fn setup_scene(
    mut commands: Commands,
    asset_server: Res<AssetServer>,
    state: Res<SanctuaryState>,
) {
    commands.spawn(Camera2d);
    spawn_level_geometry(&mut commands, &asset_server, &state.level);

    commands.spawn((
        HudText,
        Text::new(state.dialogue_line.clone()),
        TextFont {
            font_size: 14.0,
            ..default()
        },
        TextColor(Color::srgb(0.9, 0.94, 0.98)),
        Node {
            position_type: PositionType::Absolute,
            top: Val::Px(12.0),
            left: Val::Px(14.0),
            max_width: Val::Px(920.0),
            ..default()
        },
    ));
}

fn move_player(
    time: Res<Time>,
    keys: Res<ButtonInput<KeyCode>>,
    bridge: Res<MiseBridgeState>,
    state: Res<SanctuaryState>,
    mut player_q: Query<&mut Transform, With<PlayerTag>>,
) {
    if bridge.paused {
        return;
    }
    let Ok(mut tf) = player_q.get_single_mut() else {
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
    }
    if keys.pressed(KeyCode::KeyD) || keys.pressed(KeyCode::ArrowRight) {
        dir.x += 1.0;
    }
    if dir != Vec2::ZERO {
        let delta = dir.normalize() * 165.0 * time.delta_secs();
        let next_x = (tf.translation.x + delta.x).clamp(-350.0, 350.0);
        if !collides_with_level(&state.level, state.gate_open, Vec2::new(next_x, tf.translation.y)) {
            tf.translation.x = next_x;
        }
        let next_y = (tf.translation.y + delta.y).clamp(-155.0, 155.0);
        if !collides_with_level(&state.level, state.gate_open, Vec2::new(tf.translation.x, next_y)) {
            tf.translation.y = next_y;
        }
    }
}

fn update_world_anim(
    time: Res<Time>,
    bridge: Res<MiseBridgeState>,
    mut guard_q: Query<(&mut Transform, &mut GuardPatrol)>,
    mut torch_q: Query<(&mut Sprite, &TorchGlow)>,
) {
    if bridge.paused {
        return;
    }
    for (mut tf, mut patrol) in &mut guard_q {
        tf.translation.y += patrol.dir * 52.0 * time.delta_secs();
        if (tf.translation.y - patrol.base_y).abs() > 70.0 {
            patrol.dir *= -1.0;
        }
    }
    let t = time.elapsed_secs();
    for (mut sprite, glow) in &mut torch_q {
        let flicker = (t * glow.hz).sin() * 0.06;
        sprite.color.set_alpha((glow.base_alpha + flicker).clamp(0.12, 0.45));
    }
}

fn handle_interact_and_reload(
    mut commands: Commands,
    keys: Res<ButtonInput<KeyCode>>,
    asset_server: Res<AssetServer>,
    mut state: ResMut<SanctuaryState>,
    world_q: Query<Entity, With<WorldEntity>>,
    player_q: Query<&Transform, With<PlayerTag>>,
    mut gate_q: Query<&mut Visibility, With<GateEntity>>,
    pickup_q: Query<(Entity, &Transform, &PickupEntity)>,
) {
    if keys.just_pressed(KeyCode::KeyR) {
        if let Ok(reloaded) = load_level(&PathBuf::from(".")) {
            for ent in &world_q {
                commands.entity(ent).despawn_recursive();
            }
            state.level = reloaded;
            state.gate_open = false;
            state.has_signet = false;
            state.has_relic = false;
            spawn_level_geometry(&mut commands, &asset_server, &state.level);
            state.dialogue_line = "Reloaded data/levels/sanctuary.json".into();
        }
        return;
    }

    if !keys.just_pressed(KeyCode::KeyE) {
        return;
    }
    let Ok(ptf) = player_q.get_single() else {
        return;
    };
    let p = ptf.translation.truncate();

    let near_lever = state
        .level
        .gates
        .iter()
        .any(|gate| p.distance(to_world(gate.lever_x, gate.lever_y)) < 42.0);
    if near_lever {
        state.gate_open = !state.gate_open;
        for mut vis in &mut gate_q {
            *vis = if state.gate_open { Visibility::Hidden } else { Visibility::Visible };
        }
        state.dialogue_line = if state.gate_open {
            "Iron Vault Gate opened!".into()
        } else {
            "Iron Vault Gate closed.".into()
        };
    }

    for (ent, tf, pk) in &pickup_q {
        if p.distance(tf.translation.truncate()) < 36.0 {
            if pk.id == "warden_signet" {
                state.has_signet = true;
                state.dialogue_line = "Picked up Warden's Signet!".into();
            } else if pk.id == "spirit_lantern_relic" {
                state.has_relic = true;
                state.dialogue_line = "Claimed the Spirit Lantern Relic!".into();
            }
            commands.entity(ent).despawn_recursive();
        }
    }
}

fn update_hud(
    state: Res<SanctuaryState>,
    bridge: Res<MiseBridgeState>,
    mut hud_q: Query<&mut Text, With<HudText>>,
) {
    if let Ok(mut text) = hud_q.get_single_mut() {
        let suffix = if !bridge.last_toast.is_empty() {
            format!("  |  {}", bridge.last_toast)
        } else {
            String::new()
        };
        let pause_tag = if bridge.paused { "  |  PAUSED (F10)" } else { "" };
        text.0 = format!(
            "Lantern Ward (Rust + Bevy)  |  Signet: {}  |  Relic: {}  |  Gate: {}{}\n{}{}",
            if state.has_signet { "YES" } else { "-" },
            if state.has_relic { "YES" } else { "-" },
            if state.gate_open { "Open" } else { "Sealed" },
            pause_tag,
            state.dialogue_line,
            suffix,
        );
    }
}
