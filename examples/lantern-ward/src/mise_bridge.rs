use bevy::app::AppExit;
use bevy::prelude::*;
use bevy::render::view::screenshot::{save_to_disk, Screenshot};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone)]
pub struct MiseLiveCommand {
    pub method: String,
    pub params: Value,
}

#[derive(Resource)]
pub struct MiseBridgeState {
    pub paused: bool,
    pub step_frames: u32,
    pub show_gizmos: bool,
    pub god_mode: bool,
    pub capture_views_mode: bool,
    pub capture_views_frames: u32,
    pub last_toast: String,
    pub toast_timer_sec: f32,
    pub toast_delay_frames: u8,
    pub heartbeat_timer: f32,
    pub consumed_boot_jump: bool,
    pub command_queue: Arc<Mutex<VecDeque<MiseLiveCommand>>>,
    pub api_host: String,
    pub api_port: u16,
}

impl Default for MiseBridgeState {
    fn default() -> Self {
        Self {
            paused: false,
            step_frames: 0,
            show_gizmos: false,
            god_mode: false,
            capture_views_mode: false,
            capture_views_frames: 0,
            last_toast: String::new(),
            toast_timer_sec: 0.0,
            toast_delay_frames: 0,
            heartbeat_timer: 0.0,
            consumed_boot_jump: false,
            command_queue: Arc::new(Mutex::new(VecDeque::new())),
            api_host: "127.0.0.1".into(),
            api_port: 4174,
        }
    }
}

impl MiseBridgeState {
    pub fn drain_commands(&self) -> Vec<MiseLiveCommand> {
        if let Ok(mut q) = self.command_queue.lock() {
            q.drain(..).collect()
        } else {
            Vec::new()
        }
    }

    pub fn push_live_state(&self, player_pos: Option<Vec2>) {
        let host = self.api_host.clone();
        let port = self.api_port;
        let body = json!({
            "project": "lantern-ward",
            "engine": "bevy",
            "level_id": "sanctuary",
            "paused": self.paused,
            "show_gizmos": self.show_gizmos,
            "god_mode": self.god_mode,
            "capabilities": [
                "pause",
                "step_frame",
                "debug_overlays",
                "god_mode",
                "refill_vitals",
                "respawn_enemies",
                "reload_data",
                "jump_to",
                "teleport_player"
            ],
            "checkpoints": [
                { "id": "sanctuary_entry", "label": "Sanctuary Entry", "scene": "sanctuary" },
                { "id": "guard_corridor", "label": "Guard Corridor", "scene": "sanctuary" },
                { "id": "high_alert", "label": "High Alert Test", "scene": "sanctuary" }
            ],
            "consumed_boot_jump": self.consumed_boot_jump,
            "player": player_pos.map(|p| json!({
                "x": (p.x + 384.0).round(),
                "y": (240.0 - p.y).round(),
                "elevation": 0
            })),
        })
        .to_string();
        thread::spawn(move || {
            if let Ok(mut stream) = TcpStream::connect((host.as_str(), port)) {
                let _ = stream.set_write_timeout(Some(Duration::from_millis(800)));
                let _ = stream.set_read_timeout(Some(Duration::from_millis(800)));
                let req = format!(
                    "POST /api/game/live-state HTTP/1.1\r\nHost: {}:{}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    host, port, body.len(), body
                );
                if stream.write_all(req.as_bytes()).is_ok() {
                    let mut resp_buf = [0u8; 256];
                    let _ = std::io::Read::read(&mut stream, &mut resp_buf);
                }
            }
        });
    }
}

fn spawn_sse_live_listener(host: String, port: u16, queue: Arc<Mutex<VecDeque<MiseLiveCommand>>>) {
    thread::spawn(move || loop {
        if let Ok(mut stream) = TcpStream::connect((host.as_str(), port)) {
            let req = format!(
                "GET /api/scene/events HTTP/1.1\r\nHost: {}:{}\r\nAccept: text/event-stream\r\nConnection: keep-alive\r\n\r\n",
                host, port
            );
            if stream.write_all(req.as_bytes()).is_ok() {
                let reader = BufReader::new(stream);
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(json_str) = line.strip_prefix("data: ") {
                        if let Ok(val) = serde_json::from_str::<Value>(json_str) {
                            if val.get("type").and_then(Value::as_str) == Some("live_command") {
                                if let Some(method) = val.get("method").and_then(Value::as_str) {
                                    let params = val.get("params").cloned().unwrap_or_else(|| json!({}));
                                    if let Ok(mut q) = queue.lock() {
                                        q.push_back(MiseLiveCommand {
                                            method: method.to_string(),
                                            params,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        thread::sleep(Duration::from_millis(1500));
    });
}

#[derive(Component)]
pub struct PlayerTag;

#[derive(Component)]
struct MiseCaptureToastNode;

#[derive(Component)]
struct MiseCaptureToastText;

pub struct MiseBridgePlugin {
    pub capture_views_mode: bool,
}

impl Plugin for MiseBridgePlugin {
    fn build(&self, app: &mut App) {
        let mut api_host = "127.0.0.1".to_string();
        let mut api_port: u16 = std::env::var("MISE_MAKER_API_PORT")
            .or_else(|_| std::env::var("STUDIO_API_PORT"))
            .ok()
            .and_then(|s| s.parse().ok())
            .unwrap_or(4174);
        if let Ok(env_url) = std::env::var("MISE_MAKER_API_URL") {
            let trimmed = env_url.trim().trim_end_matches('/');
            let without_scheme = trimmed
                .strip_prefix("http://")
                .or_else(|| trimmed.strip_prefix("https://"))
                .unwrap_or(trimmed);
            if let Some((h, p)) = without_scheme.split_once(':') {
                if !h.is_empty() {
                    api_host = h.to_string();
                }
                if let Ok(parsed) = p.split('/').next().unwrap_or("").parse::<u16>() {
                    api_port = parsed;
                }
            }
        }
        let mut state = MiseBridgeState {
            capture_views_mode: self.capture_views_mode,
            api_host,
            api_port,
            ..default()
        };
        if let Ok(raw_jump) = std::env::var("MISE_VERIFY_TARGET") {
            if let Ok(val) = serde_json::from_str::<Value>(&raw_jump) {
                state.consumed_boot_jump = true;
                if let Ok(mut q) = state.command_queue.lock() {
                    q.push_back(MiseLiveCommand {
                        method: "mise/jump_to".to_string(),
                        params: val,
                    });
                }
            }
        }
        if !self.capture_views_mode {
            spawn_sse_live_listener(state.api_host.clone(), state.api_port, Arc::clone(&state.command_queue));
            state.push_live_state(None);
        }
        app.insert_resource(state)
            .add_systems(Startup, spawn_capture_toast_ui)
            .add_systems(
                Update,
                (
                    handle_capture_hotkeys,
                    update_capture_toast_ui,
                    handle_capture_views_exit,
                    push_live_heartbeat,
                ),
            );

        #[cfg(feature = "brp")]
        {
            use bevy::remote::{http::RemoteHttpPlugin, RemotePlugin};
            app.add_plugins((RemotePlugin::default(), RemoteHttpPlugin::default()));
        }
    }
}

fn spawn_capture_toast_ui(mut commands: Commands) {
    commands
        .spawn((
            MiseCaptureToastNode,
            Visibility::Hidden,
            GlobalZIndex(999),
            Node {
                position_type: PositionType::Absolute,
                right: Val::Px(16.0),
                bottom: Val::Px(16.0),
                padding: UiRect::axes(Val::Px(12.0), Val::Px(8.0)),
                border: UiRect::all(Val::Px(1.0)),
                ..default()
            },
            BackgroundColor(Color::srgba(0.095, 0.09, 0.082, 0.94)),
            BorderColor(Color::srgba(0.24, 0.77, 0.49, 0.55)),
        ))
        .with_children(|parent| {
            parent.spawn((
                MiseCaptureToastText,
                Text::new(""),
                TextFont {
                    font_size: 12.0,
                    ..default()
                },
                TextColor(Color::srgb(0.95, 0.93, 0.90)),
            ));
        });
}

fn update_capture_toast_ui(
    time: Res<Time>,
    mut state: ResMut<MiseBridgeState>,
    mut node_q: Query<&mut Visibility, With<MiseCaptureToastNode>>,
    mut text_q: Query<&mut Text, With<MiseCaptureToastText>>,
) {
    if state.toast_delay_frames > 0 {
        state.toast_delay_frames -= 1;
        for mut vis in &mut node_q {
            *vis = Visibility::Hidden;
        }
        return;
    }
    if state.toast_timer_sec > 0.0 {
        state.toast_timer_sec = (state.toast_timer_sec - time.delta_secs()).max(0.0);
        for mut vis in &mut node_q {
            *vis = if state.toast_timer_sec > 0.0 {
                Visibility::Visible
            } else {
                Visibility::Hidden
            };
        }
        for mut txt in &mut text_q {
            txt.0 = state.last_toast.clone();
        }
    }
}

fn push_live_heartbeat(
    time: Res<Time>,
    mut state: ResMut<MiseBridgeState>,
    player_q: Query<&Transform, With<PlayerTag>>,
) {
    if state.capture_views_mode {
        return;
    }
    state.heartbeat_timer += time.delta_secs();
    if state.heartbeat_timer >= 4.0 {
        state.heartbeat_timer = 0.0;
        let player_pos = player_q.get_single().ok().map(|t| t.translation.truncate());
        state.push_live_state(player_pos);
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
    state.last_toast = if pause_snap && state.paused {
        format!("Paused & captured — {stem}.png")
    } else {
        format!("Capture saved — {stem}.png")
    };
    state.toast_delay_frames = 2;
    state.toast_timer_sec = 2.6;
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
