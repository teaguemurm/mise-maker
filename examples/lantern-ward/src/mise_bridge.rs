use bevy::app::AppExit;
use bevy::prelude::*;
use bevy::render::view::screenshot::{save_to_disk, Screenshot};
use serde_json::json;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Resource, Default)]
pub struct MiseBridgeState {
    pub paused: bool,
    pub capture_views_mode: bool,
    pub capture_views_frames: u32,
    pub last_toast: String,
}

#[derive(Component)]
pub struct PlayerTag;

pub struct MiseBridgePlugin {
    pub capture_views_mode: bool,
}

impl Plugin for MiseBridgePlugin {
    fn build(&self, app: &mut App) {
        app.insert_resource(MiseBridgeState {
            capture_views_mode: self.capture_views_mode,
            ..default()
        })
        .add_systems(Update, (handle_capture_hotkeys, handle_capture_views_exit));

        #[cfg(feature = "brp")]
        {
            use bevy::remote::{http::RemoteHttpPlugin, RemotePlugin};
            app.add_plugins((RemotePlugin::default(), RemoteHttpPlugin::default()));
        }
    }
}

fn write_capture_meta(
    captures_dir: &PathBuf,
    stem: &str,
    paused: bool,
    player_pos: Option<Vec2>,
    viewport: (f32, f32),
) {
    let meta_path = captures_dir.join(format!("{stem}.meta.json"));
    let meta = json!({
        "captured_at": SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0),
        "source": "hotkey",
        "paused_on_capture": paused,
        "level_id": "sanctuary",
        "camera": { "x": 384, "y": 240, "zoom": 1.0 },
        "viewport": { "width": viewport.0 as u32, "height": viewport.1 as u32 },
        "player": player_pos.map(|p| json!({
            "x": (p.x + 384.0).round(),
            "y": (240.0 - p.y).round(),
            "elevation": 0
        })),
    });
    if let Ok(pretty) = serde_json::to_string_pretty(&meta) {
        let _ = fs::write(meta_path, pretty);
    }
}

fn handle_capture_hotkeys(
    mut commands: Commands,
    keys: Res<ButtonInput<KeyCode>>,
    mut state: ResMut<MiseBridgeState>,
    windows: Query<&Window>,
    player_q: Query<&Transform, With<PlayerTag>>,
) {
    let silent = keys.just_pressed(KeyCode::Backslash);
    let pause_snap = keys.just_pressed(KeyCode::F10);
    if !silent && !pause_snap {
        return;
    }
    if pause_snap {
        state.paused = !state.paused;
    }

    let captures_dir = PathBuf::from("docs/captures");
    let _ = fs::create_dir_all(&captures_dir);
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let stem = format!("lantern_ward_{ts}");
    let png_path = captures_dir.join(format!("{stem}.png"));

    let viewport = windows
        .get_single()
        .map(|w| (w.width(), w.height()))
        .unwrap_or((960.0, 540.0));
    let player_pos = player_q.get_single().ok().map(|t| t.translation.truncate());

    write_capture_meta(&captures_dir, &stem, pause_snap && state.paused, player_pos, viewport);
    commands
        .spawn(Screenshot::primary_window())
        .observe(save_to_disk(png_path.clone()));
    state.last_toast = format!("Saved capture -> {}", png_path.display());
    info!("{}", state.last_toast);
}

fn handle_capture_views_exit(
    mut commands: Commands,
    mut state: ResMut<MiseBridgeState>,
    mut exit: EventWriter<AppExit>,
    windows: Query<&Window>,
    player_q: Query<&Transform, With<PlayerTag>>,
) {
    if !state.capture_views_mode {
        return;
    }
    state.capture_views_frames += 1;
    if state.capture_views_frames == 4 {
        let captures_dir = PathBuf::from("docs/captures");
        let _ = fs::create_dir_all(&captures_dir);
        let png_path = captures_dir.join("lantern_ward_view.png");
        let viewport = windows
            .get_single()
            .map(|w| (w.width(), w.height()))
            .unwrap_or((960.0, 540.0));
        let player_pos = player_q.get_single().ok().map(|t| t.translation.truncate());
        write_capture_meta(&captures_dir, "lantern_ward_view", false, player_pos, viewport);
        commands
            .spawn(Screenshot::primary_window())
            .observe(save_to_disk(png_path));
    } else if state.capture_views_frames >= 10 {
        exit.send(AppExit::Success);
    }
}
