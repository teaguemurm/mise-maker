import fs from 'node:fs';
import path from 'node:path';
import type { CreateProjectRequest } from '../src/shared/types.ts';
import { writeFileAtomic } from './atomicFs.ts';
import type { ResolvedStudioContext } from './config.ts';
import { resolveContainedPath } from './security.ts';

function escapeGdString(raw: string): string {
  return raw.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Generates a zero-dependency Godot 4 (GDScript) dev Autoload bridge (`mise_bridge.gd`).
 * Handles:
 * - `\` (silent) and `F10` (pause + snap) full-viewport captures (including CanvasLayer HUD)
 * - Live heartbeat + remote controls (`snap_capture`, `pause`, `debug_overlays`, `god_mode`, `reload_data`, `jump_to`, `teleport_player`, `teleport_camera`)
 * - Dev checkpoints registry + boot-time `MISE_VERIFY_TARGET` jump + `F8` next-review hotkey
 * - Non-blocking SSE listener on `/api/scene/events` for live World & Scene transform & data sync
 * - Frame-time telemetry batching to `/api/perf/ingest`
 * - Log/error forwarding to `/api/game/logs/ingest` (`stream: "godot"`)
 */
export function buildMiseBridgeGd(projectSlug: string, apiPort = 4174): string {
  const safeSlug = escapeGdString(projectSlug || 'godot-game');
  return `extends Node
## Zero-dependency Mise Maker dev bridge Autoload for Godot 4 (GDScript).
## Automatically connects when Mise Maker Studio is running locally; stays quiet offline.

signal live_transform_received(payload: Dictionary)
signal data_reload_requested(file_path: String)
signal debug_state_changed(state: Dictionary)
signal capture_completed(ok: bool, rel_path: String)
signal verify_jump_requested(target: Dictionary)
signal checkpoint_requested(checkpoint_id: String, target: Dictionary)

const DEFAULT_SIDE_CAR_HOST := "127.0.0.1"
const DEFAULT_SIDE_CAR_PORT := ${apiPort}

@export var sidecar_url: String = "http://127.0.0.1:${apiPort}"
@export var project_slug: String = "${safeSlug}"
@export var max_capture_width: int = 1920
@export var show_capture_popup: bool = true
@export var write_disk_fallback_when_offline: bool = true

var silent_hotkey: Key = KEY_BACKSLASH
var pause_hotkey: Key = KEY_F10
var next_review_hotkey: Key = KEY_F8

var show_gizmos: bool = false
var god_mode: bool = false

var _capturing: bool = false
var _last_studio_snap_ms: int = -2000
var _heartbeat_timer: float = 0.0
var _heartbeat_in_flight: bool = false
var _perf_timer: float = 0.0
var _frame_batch: Array[float] = []
var _log_batch: Array[Dictionary] = []
var _log_timer: float = 0.0
var _live_entities: Dictionary = {}
var _checkpoints: Dictionary = {}
var _checkpoint_order: Array[String] = []
var _consumed_boot_jump: bool = false
var _jumping: bool = false

# Non-blocking SSE client for live World & Scene transforms
var _sse_client: HTTPClient = null
var _sse_state: int = 0 # 0=idle, 1=connecting, 2=requesting, 3=streaming
var _sse_buffer: String = ""
var _sse_retry_timer: float = 0.0

# Non-contaminating capture toast overlay
var _toast_layer: CanvasLayer = null
var _toast_panel: PanelContainer = null
var _toast_title: Label = null
var _toast_sub: Label = null
var _toast_until: float = 0.0

func _ready() -> void:
\tprocess_mode = Node.PROCESS_MODE_ALWAYS
\tif not OS.is_debug_build():
\t\tset_process(false)
\t\tset_process_unhandled_input(false)
\t\treturn
\tvar env_url := OS.get_environment("MISE_MAKER_API_URL").strip_edges()
\tvar env_port := OS.get_environment("MISE_MAKER_API_PORT").strip_edges()
\tif not env_url.is_empty():
\t\tsidecar_url = env_url.trim_suffix("/")
\telif not env_port.is_empty() and env_port.is_valid_int():
\t\tsidecar_url = "http://127.0.0.1:%s" % env_port
\t_build_toast_overlay()
\tvar env_jump := OS.get_environment("MISE_VERIFY_TARGET").strip_edges()
\tif not env_jump.is_empty():
\t\tvar parsed_jump: Variant = JSON.parse_string(env_jump)
\t\tif typeof(parsed_jump) == TYPE_DICTIONARY:
\t\t\t_consumed_boot_jump = true
\t\t\tcall_deferred("_execute_verify_jump", parsed_jump as Dictionary)
\t_send_heartbeat()
\t_connect_sse()

func _exit_tree() -> void:
\tif _sse_client != null:
\t\t_sse_client.close()
\t\t_sse_client = null

func register_live_entity(entity_id: String, node: Node) -> void:
\tif entity_id.is_empty() or node == null:
\t\treturn
\t_live_entities[entity_id] = weakref(node)

func unregister_live_entity(entity_id: String) -> void:
\t_live_entities.erase(entity_id)

func register_checkpoint(id: String, label: String, callback: Callable, scene: String = "", description: String = "") -> void:
\tif id.strip_edges().is_empty():
\t\treturn
\tvar clean_id := id.strip_edges()
\tif not _checkpoints.has(clean_id):
\t\t_checkpoint_order.append(clean_id)
\t_checkpoints[clean_id] = {
\t\t"id": clean_id,
\t\t"label": label if not label.strip_edges().is_empty() else clean_id,
\t\t"callback": callback,
\t\t"scene": scene.strip_edges(),
\t\t"description": description.strip_edges(),
\t}

func unregister_checkpoint(id: String) -> void:
\tvar clean_id := id.strip_edges()
\t_checkpoints.erase(clean_id)
\t_checkpoint_order.erase(clean_id)

func clear_checkpoints() -> void:
\t_checkpoints.clear()
\t_checkpoint_order.clear()

func request_next_review_point() -> void:
\t_post_fire_and_forget("/api/game/verify-jump-next", { "autoStart": false })

func log_to_studio(level: String, message: String, source: String = "godot") -> void:
\tif not OS.is_debug_build() or message.strip_edges().is_empty():
\t\treturn
\t_log_batch.append({
\t\t"stream": "godot",
\t\t"level": level,
\t\t"source": source,
\t\t"message": message.left(1000),
\t})
\tif _log_batch.size() > 64:
\t\t_log_batch.pop_front()

func log_warn(message: String, source: String = "godot") -> void:
\tlog_to_studio("warn", message, source)

func log_error(message: String, source: String = "godot") -> void:
\tlog_to_studio("error", message, source)

func _unhandled_input(event: InputEvent) -> void:
\tif not (event is InputEventKey):
\t\treturn
\tvar key_ev := event as InputEventKey
\tif not key_ev.pressed or key_ev.echo:
\t\treturn
\tif key_ev.keycode == silent_hotkey or key_ev.physical_keycode == silent_hotkey:
\t\tget_viewport().set_input_as_handled()
\t\tcapture_and_upload(false, "hotkey")
\telif key_ev.keycode == pause_hotkey or key_ev.physical_keycode == pause_hotkey:
\t\tget_viewport().set_input_as_handled()
\t\tcapture_and_upload(true, "hotkey")
\telif key_ev.keycode == next_review_hotkey or key_ev.physical_keycode == next_review_hotkey:
\t\tget_viewport().set_input_as_handled()
\t\trequest_next_review_point()

func _process(delta: float) -> void:
\tvar now_sec := Time.get_ticks_msec() / 1000.0
\tif _toast_panel != null and _toast_panel.visible and now_sec >= _toast_until:
\t\t_toast_panel.visible = false

\t_frame_batch.append(delta * 1000.0)
\t_perf_timer += delta
\tif _perf_timer >= 1.0 and not _frame_batch.is_empty():
\t\t_flush_perf_batch()
\t\t_perf_timer = 0.0

\t_heartbeat_timer += delta
\tif _heartbeat_timer >= 1.2 and not _heartbeat_in_flight:
\t\t_heartbeat_timer = 0.0
\t\t_send_heartbeat()

\t_log_timer += delta
\tif _log_timer >= 0.6 and not _log_batch.is_empty():
\t\t_log_timer = 0.0
\t\t_flush_logs()

\t_poll_sse(delta)

func _parse_sidecar_endpoint() -> Dictionary:
\tvar clean := sidecar_url.trim_suffix("/")
\tvar host := DEFAULT_SIDE_CAR_HOST
\tvar port := DEFAULT_SIDE_CAR_PORT
\tvar without_scheme := clean.replace("http://", "").replace("https://", "")
\tvar colon_idx := without_scheme.find(":")
\tif colon_idx >= 0:
\t\thost = without_scheme.left(colon_idx)
\t\tvar port_part := without_scheme.substr(colon_idx + 1).split("/")[0]
\t\tvar parsed_port := int(port_part)
\t\tif parsed_port > 0:
\t\t\tport = parsed_port
\telif not without_scheme.is_empty():
\t\thost = without_scheme.split("/")[0]
\treturn { "host": host, "port": port }

func _connect_sse() -> void:
\tif _sse_client != null:
\t\t_sse_client.close()
\tvar ep := _parse_sidecar_endpoint()
\t_sse_client = HTTPClient.new()
\tvar err := _sse_client.connect_to_host(str(ep["host"]), int(ep["port"]))
\tif err != OK:
\t\t_sse_state = 0
\t\t_sse_retry_timer = 3.0
\t\treturn
\t_sse_state = 1
\t_sse_buffer = ""

func _poll_sse(delta: float) -> void:
\tif _sse_state == 0:
\t\t_sse_retry_timer -= delta
\t\tif _sse_retry_timer <= 0.0:
\t\t\t_connect_sse()
\t\treturn
\tif _sse_client == null:
\t\t_sse_state = 0
\t\t_sse_retry_timer = 3.0
\t\treturn

\t_sse_client.poll()
\tvar status := _sse_client.get_status()
\tif status == HTTPClient.STATUS_DISCONNECTED or status == HTTPClient.STATUS_CANT_CONNECT or status == HTTPClient.STATUS_CANT_RESOLVE or status == HTTPClient.STATUS_CONNECTION_ERROR:
\t\t_sse_client.close()
\t\t_sse_state = 0
\t\t_sse_retry_timer = 3.0
\t\treturn

\tif _sse_state == 1 and status == HTTPClient.STATUS_CONNECTED:
\t\tvar err := _sse_client.request(HTTPClient.METHOD_GET, "/api/scene/events", ["Accept: text/event-stream"])
\t\tif err != OK:
\t\t\t_sse_client.close()
\t\t\t_sse_state = 0
\t\t\t_sse_retry_timer = 3.0
\t\t\treturn
\t\t_sse_state = 2
\t\treturn

\tif _sse_state == 2 and _sse_client.has_response():
\t\tvar code := _sse_client.get_response_code()
\t\tif code >= 200 and code < 300:
\t\t\t_sse_state = 3
\t\telse:
\t\t\t_sse_client.close()
\t\t\t_sse_state = 0
\t\t\t_sse_retry_timer = 3.0
\t\treturn

\tif _sse_state == 3 and status == HTTPClient.STATUS_BODY:
\t\tvar chunk := _sse_client.read_response_body_chunk()
\t\tif chunk.is_empty():
\t\t\treturn
\t\t_sse_buffer += chunk.get_string_from_utf8()
\t\twhile true:
\t\t\tvar split_idx := _sse_buffer.find("\\n\\n")
\t\t\tif split_idx < 0:
\t\t\t\tbreak
\t\t\tvar raw_event := _sse_buffer.left(split_idx)
\t\t\t_sse_buffer = _sse_buffer.substr(split_idx + 2)
\t\t\tfor line in raw_event.split("\\n"):
\t\t\t\tvar trimmed := line.strip_edges()
\t\t\t\tif trimmed.begins_with("data:"):
\t\t\t\t\tvar json_str := trimmed.substr(5).strip_edges()
\t\t\t\t\tvar parsed: Variant = JSON.parse_string(json_str)
\t\t\t\t\tif typeof(parsed) == TYPE_DICTIONARY:
\t\t\t\t\t\t_handle_scene_event(parsed as Dictionary)

func _handle_scene_event(ev: Dictionary) -> void:
\tvar ev_type := str(ev.get("type", ""))
\tif ev_type == "transform":
\t\t_apply_live_transform(ev)
\t\tlive_transform_received.emit(ev)
\telif ev_type == "data_saved" or ev_type == "external_file_changed":
\t\tvar file_path := str(ev.get("path", ev.get("file", "")))
\t\tif not file_path.is_empty():
\t\t\tdata_reload_requested.emit(file_path)
\telif ev_type == "live_command":
\t\t_handle_live_command(ev)

func _handle_live_command(cmd: Dictionary) -> void:
\tvar method := str(cmd.get("method", ""))
\tvar params: Dictionary = {}
\tif typeof(cmd.get("params")) == TYPE_DICTIONARY:
\t\tparams = cmd["params"] as Dictionary
\tif method == "mise/snap_capture":
\t\tvar now_ms := Time.get_ticks_msec()
\t\tif now_ms - _last_studio_snap_ms < 1500:
\t\t\treturn
\t\t_last_studio_snap_ms = now_ms
\t\tvar should_pause := bool(params.get("pause", false))
\t\tcapture_and_upload(should_pause, "studio")
\telif method == "mise/set_debug":
\t\tif params.has("paused"):
\t\t\tget_tree().paused = bool(params["paused"])
\t\tif params.has("show_gizmos"):
\t\t\tshow_gizmos = bool(params["show_gizmos"])
\t\tif params.has("god_mode"):
\t\t\tgod_mode = bool(params["god_mode"])
\t\tdebug_state_changed.emit({
\t\t\t"paused": get_tree().paused,
\t\t\t"show_gizmos": show_gizmos,
\t\t\t"god_mode": god_mode,
\t\t})
\telif method == "mise/reload_data" or method == "mise/data_saved":
\t\tdata_reload_requested.emit(str(params.get("path", params.get("file", ""))))
\telif method == "mise/set_transform":
\t\t_apply_live_transform(params)
\t\tlive_transform_received.emit(params)
\telif method == "mise/jump_to":
\t\t_execute_verify_jump(params)
\telif method == "mise/teleport_player":
\t\t_apply_player_teleport(params)
\telif method == "mise/teleport_camera":
\t\t_apply_camera_pose(params)

func _find_player_node() -> Node:
\tvar players := get_tree().get_nodes_in_group("player")
\tif not players.is_empty():
\t\treturn players[0]
\tfor key in ["player", "hero_spawn", "hero"]:
\t\tif _live_entities.has(key):
\t\t\tvar wr: WeakRef = _live_entities[key] as WeakRef
\t\t\tvar ref_node: Node = wr.get_ref() as Node if wr != null else null
\t\t\tif ref_node != null:
\t\t\t\treturn ref_node
\tvar cur := get_tree().current_scene
\tif cur != null:
\t\tvar found := cur.find_child("Hero", true, false)
\t\tif found == null:
\t\t\tfound = cur.find_child("Player", true, false)
\t\treturn found
\treturn null

func _search_tscn_recursive(dir_path: String, target_base: String) -> String:
\tvar dir := DirAccess.open(dir_path)
\tif dir == null:
\t\treturn ""
\tdir.list_dir_begin()
\tvar entry := dir.get_next()
\twhile not entry.is_empty():
\t\tif not entry.begins_with("."):
\t\t\tvar full := dir_path.path_join(entry)
\t\t\tif dir.current_is_dir():
\t\t\t\tvar sub := _search_tscn_recursive(full, target_base)
\t\t\t\tif not sub.is_empty():
\t\t\t\t\tdir.list_dir_end()
\t\t\t\t\treturn sub
\t\t\telif entry.get_extension().to_lower() == "tscn" and entry.get_basename().to_lower() == target_base:
\t\t\t\tdir.list_dir_end()
\t\t\t\treturn full
\t\tentry = dir.get_next()
\tdir.list_dir_end()
\treturn ""

func _resolve_scene_path(raw_scene: String) -> String:
\tvar clean := raw_scene.strip_edges()
\tif clean.is_empty():
\t\treturn ""
\tif clean.begins_with("res://") and ResourceLoader.exists(clean):
\t\treturn clean
\tvar candidates := [
\t\t"res://" + clean.trim_prefix("/"),
\t\t"res://scenes/" + clean.trim_prefix("/"),
\t\t"res://scenes/" + clean.get_basename() + ".tscn",
\t\t"res://" + clean.get_basename() + ".tscn",
\t]
\tfor cand in candidates:
\t\tif ResourceLoader.exists(cand):
\t\t\treturn cand
\treturn _search_tscn_recursive("res://scenes", clean.get_file().get_basename().to_lower())

func _apply_player_teleport(params: Dictionary) -> void:
\tvar player := _find_player_node()
\tif player == null:
\t\treturn
\tvar pos: Variant = params.get("position")
\tvar has_x := params.has("x")
\tvar has_y := params.has("y")
\tif player is Node3D:
\t\tvar p3 := player as Node3D
\t\tif typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 3:
\t\t\tvar arr := pos as Array
\t\t\tp3.global_position = Vector3(float(arr[0]), float(arr[1]), float(arr[2]))
\t\telif typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 2:
\t\t\tvar arr2 := pos as Array
\t\t\tp3.global_position = Vector3(float(arr2[0]), p3.global_position.y, float(arr2[1]))
\t\telif has_x and has_y:
\t\t\tvar z_val := float(params.get("z", params.get("y", p3.global_position.z)))
\t\t\tvar y_val := float(params.get("y", p3.global_position.y)) if params.has("z") else p3.global_position.y
\t\t\tp3.global_position = Vector3(float(params["x"]), y_val, z_val)
\t\tif player is CharacterBody3D:
\t\t\t(player as CharacterBody3D).velocity = Vector3.ZERO
\telif player is Node2D:
\t\tvar p2 := player as Node2D
\t\tif typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 2:
\t\t\tvar arr2d := pos as Array
\t\t\tp2.global_position = Vector2(float(arr2d[0]), float(arr2d[1]))
\t\telif has_x and has_y:
\t\t\tp2.global_position = Vector2(float(params["x"]), float(params["y"]))
\t\tif player is CharacterBody2D:
\t\t\t(player as CharacterBody2D).velocity = Vector2.ZERO

func _apply_camera_pose(params: Dictionary) -> void:
\tvar vp := get_viewport()
\tvar cam3 := vp.get_camera_3d()
\tif cam3 != null:
\t\tvar pos: Variant = params.get("position")
\t\tif typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 3:
\t\t\tvar p := pos as Array
\t\t\tcam3.global_position = Vector3(float(p[0]), float(p[1]), float(p[2]))
\t\tvar rot: Variant = params.get("rotation")
\t\tif typeof(rot) == TYPE_ARRAY and (rot as Array).size() >= 3:
\t\t\tvar r := rot as Array
\t\t\tcam3.global_rotation_degrees = Vector3(float(r[0]), float(r[1]), float(r[2]))
\t\telif typeof(params.get("target")) == TYPE_ARRAY and (params["target"] as Array).size() >= 3:
\t\t\tvar t := params["target"] as Array
\t\t\tvar look_pt := Vector3(float(t[0]), float(t[1]), float(t[2]))
\t\t\tif cam3.global_position.distance_squared_to(look_pt) > 0.0001:
\t\t\t\tcam3.look_at(look_pt, Vector3.UP)
\t\tif params.has("fov"):
\t\t\tcam3.fov = clampf(float(params["fov"]), 10.0, 140.0)
\t\treturn
\tvar cam2 := vp.get_camera_2d()
\tif cam2 != null:
\t\tif params.has("x") and params.has("y"):
\t\t\tcam2.global_position = Vector2(float(params["x"]), float(params["y"]))
\t\tif params.has("zoom"):
\t\t\tvar z := maxf(0.05, float(params["zoom"]))
\t\t\tcam2.zoom = Vector2(z, z)

func _execute_verify_jump(target: Dictionary) -> void:
\tif _jumping:
\t\treturn
\t_jumping = true
\tvar want_scene := str(target.get("scene", "")).strip_edges()
\tif not want_scene.is_empty():
\t\tvar resolved_scene := _resolve_scene_path(want_scene)
\t\tvar cur_scene := get_tree().current_scene
\t\tvar cur_path := cur_scene.scene_file_path if cur_scene != null else ""
\t\tif not resolved_scene.is_empty() and resolved_scene != cur_path:
\t\t\tvar err := get_tree().change_scene_to_file(resolved_scene)
\t\t\tif err == OK:
\t\t\t\tawait get_tree().process_frame
\t\t\t\tawait get_tree().process_frame

\tvar cp_id := str(target.get("checkpoint", "")).strip_edges()
\tif not cp_id.is_empty() and _checkpoints.has(cp_id):
\t\tvar cp_info: Dictionary = _checkpoints[cp_id] as Dictionary
\t\tvar cb: Variant = cp_info.get("callback")
\t\tif cb is Callable and (cb as Callable).is_valid():
\t\t\tvar fn := cb as Callable
\t\t\tif fn.get_argument_count() == 0:
\t\t\t\tfn.call()
\t\t\telse:
\t\t\t\tfn.call(target)
\t\tcheckpoint_requested.emit(cp_id, target)

\tif target.has("position") and typeof(target["position"]) == TYPE_ARRAY:
\t\t_apply_player_teleport({ "position": target["position"] })

\tif target.has("camera") and typeof(target["camera"]) == TYPE_DICTIONARY:
\t\t_apply_camera_pose(target["camera"] as Dictionary)

\tverify_jump_requested.emit(target)

\tvar rpc_val: Variant = target.get("rpc")
\tif typeof(rpc_val) == TYPE_DICTIONARY:
\t\tvar rpc_dict := rpc_val as Dictionary
\t\tvar rpc_method := str(rpc_dict.get("method", ""))
\t\tif rpc_method.begins_with("mise/") and rpc_method != "mise/jump_to":
\t\t\t_handle_live_command({ "method": rpc_method, "params": rpc_dict.get("params", {}) })

\tvar state_val: Variant = target.get("state")
\tvar keep_paused := typeof(state_val) == TYPE_DICTIONARY and bool((state_val as Dictionary).get("paused", false))
\tif not keep_paused and get_tree().paused:
\t\tget_tree().paused = false

\tDisplayServer.window_move_to_foreground()
\tvar toast_title := "Verify Jump"
\tif target.has("review_index") and target.has("review_total"):
\t\ttoast_title = "Review %s/%s" % [str(target["review_index"]), str(target["review_total"])]
\tvar toast_sub := str(target.get("label", cp_id if not cp_id.is_empty() else _get_scene_label()))
\t_show_toast(toast_title, toast_sub)
\t_jumping = false
\tif not _heartbeat_in_flight:
\t\t_send_heartbeat()

func _apply_live_transform(payload: Dictionary) -> void:
\tvar entity_id := str(payload.get("entityId", ""))
\tif entity_id.is_empty():
\t\treturn
\tvar target: Node = null
\tif _live_entities.has(entity_id):
\t\tvar wr: WeakRef = _live_entities[entity_id] as WeakRef
\t\ttarget = wr.get_ref() as Node if wr != null else null
\tif target == null:
\t\ttarget = _find_node_by_entity_id(get_tree().current_scene, entity_id)
\tif target == null:
\t\treturn
\tvar pos: Variant = payload.get("position")
\tvar rot: Variant = payload.get("rotation")
\tvar scl: Variant = payload.get("scale")
\tif target is Node3D:
\t\tvar n3 := target as Node3D
\t\tif typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 3:
\t\t\tvar p := pos as Array
\t\t\tn3.position = Vector3(float(p[0]), float(p[1]), float(p[2]))
\t\tif typeof(rot) == TYPE_ARRAY and (rot as Array).size() >= 3:
\t\t\tvar r := rot as Array
\t\t\tn3.rotation_degrees = Vector3(float(r[0]), float(r[1]), float(r[2]))
\t\tif typeof(scl) == TYPE_ARRAY and (scl as Array).size() >= 3:
\t\t\tvar s := scl as Array
\t\t\tn3.scale = Vector3(float(s[0]), float(s[1]), float(s[2]))
\telif target is Node2D:
\t\tvar n2 := target as Node2D
\t\tif typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 2:
\t\t\tvar p2 := pos as Array
\t\t\tn2.position = Vector2(float(p2[0]), float(p2[1]))
\t\tif typeof(rot) == TYPE_ARRAY and (rot as Array).size() >= 3:
\t\t\tn2.rotation_degrees = float((rot as Array)[2])
\t\tif typeof(scl) == TYPE_ARRAY and (scl as Array).size() >= 2:
\t\t\tvar s2 := scl as Array
\t\t\tn2.scale = Vector2(float(s2[0]), float(s2[1]))

func _find_node_by_entity_id(root: Node, entity_id: String) -> Node:
\tif root == null:
\t\treturn null
\tif root.has_meta("mise_entity_id") and str(root.get_meta("mise_entity_id")) == entity_id:
\t\treturn root
\tif root.name == entity_id:
\t\treturn root
\tfor child in root.get_children():
\t\tvar found := _find_node_by_entity_id(child, entity_id)
\t\tif found != null:
\t\t\treturn found
\treturn null

func _get_scene_label() -> String:
\tvar cur := get_tree().current_scene
\tif cur == null:
\t\treturn project_slug
\tif not cur.scene_file_path.is_empty():
\t\treturn cur.scene_file_path.get_file().get_basename()
\treturn cur.name

func _collect_camera_meta() -> Dictionary:
\tvar vp := get_viewport()
\tvar cam3 := vp.get_camera_3d()
\tif cam3 != null:
\t\tvar p := cam3.global_position
\t\tvar r := cam3.global_rotation_degrees
\t\treturn {
\t\t\t"position": [snappedf(p.x, 0.01), snappedf(p.y, 0.01), snappedf(p.z, 0.01)],
\t\t\t"rotation": [snappedf(r.x, 0.1), snappedf(r.y, 0.1), snappedf(r.z, 0.1)],
\t\t\t"fov": snappedf(cam3.fov, 0.1),
\t\t\t"zoom": 1.0,
\t\t}
\tvar cam2 := vp.get_camera_2d()
\tif cam2 != null:
\t\tvar p2 := cam2.global_position
\t\treturn {
\t\t\t"x": snappedf(p2.x, 0.1),
\t\t\t"y": snappedf(p2.y, 0.1),
\t\t\t"zoom": snappedf(cam2.zoom.x, 0.01),
\t\t}
\treturn { "x": 0.0, "y": 0.0, "zoom": 1.0 }

func _collect_player_meta() -> Dictionary:
\tvar players := get_tree().get_nodes_in_group("player")
\tvar player: Node = players[0] if not players.is_empty() else null
\tif player == null:
\t\tvar cur := get_tree().current_scene
\t\tif cur != null:
\t\t\tplayer = cur.find_child("Hero", true, false)
\t\t\tif player == null:
\t\t\t\tplayer = cur.find_child("Player", true, false)
\tif player is Node3D:
\t\tvar p := (player as Node3D).global_position
\t\treturn {
\t\t\t"x": snappedf(p.x, 0.01),
\t\t\t"y": snappedf(p.z, 0.01),
\t\t\t"elevation": snappedf(p.y, 0.01),
\t\t\t"world_pos": [snappedf(p.x, 0.01), snappedf(p.y, 0.01), snappedf(p.z, 0.01)],
\t\t\t"state": "active",
\t\t}
\telif player is Node2D:
\t\tvar p2 := (player as Node2D).global_position
\t\treturn {
\t\t\t"x": snappedf(p2.x, 0.1),
\t\t\t"y": snappedf(p2.y, 0.1),
\t\t\t"elevation": 0.0,
\t\t\t"state": "active",
\t\t}
\treturn {}

func capture_and_upload(pause: bool = false, source: String = "hotkey") -> void:
\tif _capturing:
\t\treturn
\t_capturing = true
\tif pause:
\t\tget_tree().paused = true
\tvar was_toast_vis := _toast_panel != null and _toast_panel.visible
\tif _toast_panel != null:
\t\t_toast_panel.visible = false

\tawait RenderingServer.frame_post_draw
\tvar vp := get_viewport()
\tvar img := vp.get_texture().get_image()
\tif img == null:
\t\t_capturing = false
\t\tcapture_completed.emit(false, "")
\t\treturn
\tif max_capture_width > 0 and img.get_width() > max_capture_width:
\t\tvar ratio := float(max_capture_width) / float(img.get_width())
\t\timg.resize(max_capture_width, maxi(1, int(round(img.get_height() * ratio))), Image.INTERPOLATE_BILINEAR)

\tvar png_bytes := img.save_png_to_buffer()
\tvar b64 := Marshalls.raw_to_base64(png_bytes)
\tvar scene_label := _get_scene_label()
\tvar cam_meta := _collect_camera_meta()
\tvar player_meta := _collect_player_meta()
\tvar entities: Array = []
\tfor group_name in ["enemy", "npc", "interactable"]:
\t\tfor node in get_tree().get_nodes_in_group(group_name):
\t\t\tif node is Node3D:
\t\t\t\tvar ep := (node as Node3D).global_position
\t\t\t\tentities.append({ "id": node.name, "kind": group_name, "x": snappedf(ep.x, 0.01), "y": snappedf(ep.z, 0.01), "z": snappedf(ep.y, 0.01) })
\t\t\telif node is Node2D:
\t\t\t\tvar ep2 := (node as Node2D).global_position
\t\t\t\tentities.append({ "id": node.name, "kind": group_name, "x": snappedf(ep2.x, 0.1), "y": snappedf(ep2.y, 0.1) })

\tvar meta := {
\t\t"engine": "Godot " + str(Engine.get_version_info().get("string", "4")),
\t\t"source": source,
\t\t"paused_on_capture": pause,
\t\t"scene": scene_label,
\t\t"level_id": scene_label,
\t\t"viewport": { "width": img.get_width(), "height": img.get_height() },
\t\t"camera": cam_meta,
\t\t"entities": entities,
\t\t"extra": { "fps": Engine.get_frames_per_second() },
\t}
\tif not player_meta.is_empty():
\t\tmeta["player"] = player_meta

\tvar payload := {
\t\t"project": project_slug,
\t\t"namePrefix": scene_label,
\t\t"pngBase64": "data:image/png;base64," + b64,
\t\t"meta": meta,
\t}

\tif was_toast_vis and _toast_panel != null:
\t\t_toast_panel.visible = true

\tvar req := HTTPRequest.new()
\treq.timeout = 4.0
\tadd_child(req)
\treq.request_completed.connect(func(result: int, code: int, _headers: PackedStringArray, body: PackedByteArray) -> void:
\t\treq.queue_free()
\t\t_capturing = false
\t\tif result == HTTPRequest.RESULT_SUCCESS and code >= 200 and code < 300:
\t\t\tvar rel := ""
\t\t\tvar parsed: Variant = JSON.parse_string(body.get_string_from_utf8())
\t\t\tif typeof(parsed) == TYPE_DICTIONARY:
\t\t\t\trel = str((parsed as Dictionary).get("rel", ""))
\t\t\t_show_toast("Capture saved", rel if not rel.is_empty() else scene_label)
\t\t\tcapture_completed.emit(true, rel)
\t\telif write_disk_fallback_when_offline:
\t\t\tvar disk_rel := _save_capture_to_disk(scene_label, png_bytes, meta)
\t\t\tif not disk_rel.is_empty():
\t\t\t\t_show_toast("Capture saved (local)", disk_rel)
\t\t\t\tcapture_completed.emit(true, disk_rel)
\t\t\telse:
\t\t\t\tcapture_completed.emit(false, "")
\t\telse:
\t\t\tcapture_completed.emit(false, "")
\t)
\tvar err := req.request(
\t\tsidecar_url.trim_suffix("/") + "/api/captures/ingest",
\t\t["Content-Type: application/json"],
\t\tHTTPClient.METHOD_POST,
\t\tJSON.stringify(payload)
\t)
\tif err != OK:
\t\treq.queue_free()
\t\t_capturing = false
\t\tif write_disk_fallback_when_offline:
\t\t\tvar fallback_rel := _save_capture_to_disk(scene_label, png_bytes, meta)
\t\t\tcapture_completed.emit(not fallback_rel.is_empty(), fallback_rel)
\t\telse:
\t\t\tcapture_completed.emit(false, "")

func _save_capture_to_disk(scene_label: String, png_bytes: PackedByteArray, meta: Dictionary) -> String:
\tvar dir_abs := ProjectSettings.globalize_path("res://docs/captures")
\tDirAccess.make_dir_recursive_absolute(dir_abs)
\tvar stamp := Time.get_datetime_string_from_system(true).replace(":", "-").replace("T", "_")
\tvar file_name := "%s_%s.png" % [scene_label, stamp]
\tvar png_path := dir_abs.path_join(file_name)
\tvar f := FileAccess.open(png_path, FileAccess.WRITE)
\tif f == null:
\t\treturn ""
\tf.store_buffer(png_bytes)
\tf.close()
\tvar mf := FileAccess.open(dir_abs.path_join("%s_%s.meta.json" % [scene_label, stamp]), FileAccess.WRITE)
\tif mf != null:
\t\tmf.store_string(JSON.stringify(meta, "  "))
\t\tmf.close()
\treturn file_name

func _collect_checkpoints_payload() -> Array:
\tvar out: Array = []
\tfor cp_id in _checkpoint_order:
\t\tif not _checkpoints.has(cp_id):
\t\t\tcontinue
\t\tvar cp: Dictionary = _checkpoints[cp_id] as Dictionary
\t\tvar entry := {
\t\t\t"id": str(cp.get("id", cp_id)),
\t\t\t"label": str(cp.get("label", cp_id)),
\t\t}
\t\tvar sc := str(cp.get("scene", ""))
\t\tif not sc.is_empty():
\t\t\tentry["scene"] = sc
\t\tvar desc := str(cp.get("description", ""))
\t\tif not desc.is_empty():
\t\t\tentry["description"] = desc
\t\tout.append(entry)
\treturn out

func _send_heartbeat() -> void:
\t_heartbeat_in_flight = true
\tvar scene_label := _get_scene_label()
\tvar payload := {
\t\t"project": project_slug,
\t\t"engine": "godot",
\t\t"level_id": scene_label,
\t\t"paused": get_tree().paused,
\t\t"show_gizmos": show_gizmos,
\t\t"god_mode": god_mode,
\t\t"capabilities": ["snap_capture", "pause", "debug_overlays", "god_mode", "reload_data", "jump_to", "teleport_player", "teleport_camera"],
\t\t"checkpoints": _collect_checkpoints_payload(),
\t\t"camera": _collect_camera_meta(),
\t}
\tif _consumed_boot_jump:
\t\tpayload["consumed_boot_jump"] = true
\tvar player_meta := _collect_player_meta()
\tif not player_meta.is_empty():
\t\tpayload["player"] = player_meta
\tvar req := HTTPRequest.new()
\treq.timeout = 2.0
\tadd_child(req)
\treq.request_completed.connect(func(result: int, code: int, _headers: PackedStringArray, body: PackedByteArray) -> void:
\t\treq.queue_free()
\t\t_heartbeat_in_flight = false
\t\tif result != HTTPRequest.RESULT_SUCCESS or code < 200 or code >= 300:
\t\t\treturn
\t\tvar parsed: Variant = JSON.parse_string(body.get_string_from_utf8())
\t\tif typeof(parsed) != TYPE_DICTIONARY:
\t\t\treturn
\t\tvar dict := parsed as Dictionary
\t\tif typeof(dict.get("capture")) == TYPE_DICTIONARY:
\t\t\tvar cap := dict["capture"] as Dictionary
\t\t\tvar s_key := str(cap.get("silentHotkey", ""))
\t\t\tvar p_key := str(cap.get("pauseHotkey", ""))
\t\t\tif not s_key.is_empty():
\t\t\t\tvar mapped_s := _map_js_key(s_key)
\t\t\t\tif mapped_s != KEY_NONE:
\t\t\t\t\tsilent_hotkey = mapped_s
\t\t\tif not p_key.is_empty():
\t\t\t\tvar mapped_p := _map_js_key(p_key)
\t\t\t\tif mapped_p != KEY_NONE:
\t\t\t\t\tpause_hotkey = mapped_p
\t\tif typeof(dict.get("commands")) == TYPE_ARRAY:
\t\t\tfor cmd in (dict["commands"] as Array):
\t\t\t\tif typeof(cmd) == TYPE_DICTIONARY:
\t\t\t\t\t_handle_live_command(cmd as Dictionary)
\t)
\tvar err := req.request(
\t\tsidecar_url.trim_suffix("/") + "/api/game/live-state",
\t\t["Content-Type: application/json"],
\t\tHTTPClient.METHOD_POST,
\t\tJSON.stringify(payload)
\t)
\tif err != OK:
\t\treq.queue_free()
\t\t_heartbeat_in_flight = false

func _flush_perf_batch() -> void:
\tvar frames: Array = []
\tfor ms in _frame_batch:
\t\tframes.append({ "frame_ms": snappedf(ms, 0.01) })
\t_frame_batch.clear()
\tvar payload := {
\t\t"project": project_slug,
\t\t"engine": "godot",
\t\t"scene": _get_scene_label(),
\t\t"frames": frames,
\t}
\t_post_fire_and_forget("/api/perf/ingest", payload)

func _flush_logs() -> void:
\tvar entries := _log_batch.duplicate()
\t_log_batch.clear()
\t_post_fire_and_forget("/api/game/logs/ingest", { "entries": entries })

func _post_fire_and_forget(route: String, payload: Dictionary) -> void:
\tvar req := HTTPRequest.new()
\treq.timeout = 2.0
\tadd_child(req)
\treq.request_completed.connect(func(_r: int, _c: int, _h: PackedStringArray, _b: PackedByteArray) -> void:
\t\treq.queue_free()
\t)
\tvar err := req.request(
\t\tsidecar_url.trim_suffix("/") + route,
\t\t["Content-Type: application/json"],
\t\tHTTPClient.METHOD_POST,
\t\tJSON.stringify(payload)
\t)
\tif err != OK:
\t\treq.queue_free()

func _map_js_key(code: String) -> Key:
\tmatch code:
\t\t"Backslash": return KEY_BACKSLASH
\t\t"F9": return KEY_F9
\t\t"F10": return KEY_F10
\t\t"F11": return KEY_F11
\t\t"F12": return KEY_F12
\t\t_: return KEY_NONE

func _build_toast_overlay() -> void:
\tif not show_capture_popup:
\t\treturn
\t_toast_layer = CanvasLayer.new()
\t_toast_layer.layer = 128
\tadd_child(_toast_layer)
\t_toast_panel = PanelContainer.new()
\t_toast_panel.visible = false
\t_toast_panel.set_anchors_preset(Control.PRESET_TOP_RIGHT)
\t_toast_panel.offset_left = -280
\t_toast_panel.offset_top = 16
\t_toast_panel.offset_right = -16
\t_toast_panel.offset_bottom = 68
\tvar style := StyleBoxFlat.new()
\tstyle.bg_color = Color(0.095, 0.09, 0.082, 0.92)
\tstyle.border_color = Color(0.95, 0.76, 0.25, 0.65)
\tstyle.set_border_width_all(1)
\tstyle.set_corner_radius_all(6)
\tstyle.content_margin_left = 12
\tstyle.content_margin_right = 12
\tstyle.content_margin_top = 8
\tstyle.content_margin_bottom = 8
\t_toast_panel.add_theme_stylebox_override("panel", style)
\tvar vbox := VBoxContainer.new()
\t_toast_title = Label.new()
\t_toast_title.add_theme_font_size_override("font_size", 13)
\t_toast_title.add_theme_color_override("font_color", Color(0.96, 0.94, 0.88))
\t_toast_sub = Label.new()
\t_toast_sub.add_theme_font_size_override("font_size", 11)
\t_toast_sub.add_theme_color_override("font_color", Color(0.75, 0.74, 0.70))
\tvbox.add_child(_toast_title)
\tvbox.add_child(_toast_sub)
\t_toast_panel.add_child(vbox)
\t_toast_layer.add_child(_toast_panel)

func _show_toast(title: String, subtitle: String) -> void:
\tif not show_capture_popup or _toast_panel == null:
\t\treturn
\t_toast_title.text = title
\t_toast_sub.text = subtitle
\t_toast_panel.visible = true
\t_toast_until = Time.get_ticks_msec() / 1000.0 + 2.4
`;
}

/**
 * Idempotently registers an Autoload entry inside `project.godot`.
 */
export function registerGodotAutoload(
  gameDir: string,
  autoloadName = 'MiseBridge',
  resPath = '*res://addons/mise_maker/mise_bridge.gd'
): { updated: boolean; alreadyPresent: boolean } {
  const projectFile = path.join(gameDir, 'project.godot');
  if (!fs.existsSync(projectFile)) {
    return { updated: false, alreadyPresent: false };
  }
  const raw = fs.readFileSync(projectFile, 'utf-8');
  const lineEntry = `${autoloadName}="${resPath}"`;
  const keyRe = new RegExp(`^\\s*${autoloadName}\\s*=`, 'm');

  const sectionMatch = raw.match(/^\[autoload\]\s*$/m);
  if (sectionMatch && sectionMatch.index !== undefined) {
    const afterStart = sectionMatch.index + sectionMatch[0].length;
    const rest = raw.slice(afterStart);
    const nextSectionIdx = rest.search(/^\[[^\]]+\]\s*$/m);
    const sectionBody = nextSectionIdx >= 0 ? rest.slice(0, nextSectionIdx) : rest;
    if (keyRe.test(sectionBody)) {
      return { updated: false, alreadyPresent: true };
    }
    const insertPos = afterStart + (nextSectionIdx >= 0 ? nextSectionIdx : rest.length);
    const before = raw.slice(0, insertPos).replace(/\s*$/, '');
    const after = raw.slice(insertPos);
    const nextRaw = after ? `${before}\n${lineEntry}\n\n${after}` : `${before}\n${lineEntry}\n`;
    writeFileAtomic(projectFile, nextRaw);
    return { updated: true, alreadyPresent: false };
  }

  const trimmed = raw.replace(/\s*$/, '');
  const nextRaw = `${trimmed}\n\n[autoload]\n\n${lineEntry}\n`;
  writeFileAtomic(projectFile, nextRaw);
  return { updated: true, alreadyPresent: false };
}

/**
 * Scaffolds `addons/mise_maker/mise_bridge.gd` into a Godot project directory
 * and optionally registers it as an Autoload in `project.godot`.
 */
export function scaffoldGodotBridge(
  gameDir: string,
  opts: {
    projectSlug?: string;
    apiPort?: number;
    overwrite?: boolean;
    registerAutoload?: boolean;
  } = {}
): { created: string[]; skipped: string[]; autoloadRegistered: boolean } {
  const created: string[] = [];
  const skipped: string[] = [];
  const rel = 'addons/mise_maker/mise_bridge.gd';
  const target = resolveContainedPath(gameDir, rel, {
    label: 'godot bridge script',
    allowRoot: false,
    rejectSymlinkLeaf: true,
    statusCode: 403,
  });

  if (fs.existsSync(target) && !opts.overwrite) {
    skipped.push(rel);
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    writeFileAtomic(target, buildMiseBridgeGd(opts.projectSlug || path.basename(gameDir), opts.apiPort || 4174));
    created.push(rel);
  }

  let autoloadRegistered = false;
  if (opts.registerAutoload !== false && fs.existsSync(path.join(gameDir, 'project.godot'))) {
    const reg = registerGodotAutoload(gameDir);
    autoloadRegistered = reg.updated || reg.alreadyPresent;
    if (reg.updated) {
      created.push('project.godot [autoload]');
    }
  }

  return { created, skipped, autoloadRegistered };
}

export function scaffoldGodotBridgeForContext(
  ctx: ResolvedStudioContext,
  opts: { overwrite?: boolean; registerAutoload?: boolean } = {}
): { created: string[]; skipped: string[]; autoloadRegistered: boolean } {
  return scaffoldGodotBridge(ctx.gameDir, {
    projectSlug: ctx.config.project,
    apiPort: ctx.apiPort || 4174,
    overwrite: opts.overwrite,
    registerAutoload: opts.registerAutoload,
  });
}

/**
 * Scaffolds a minimal runnable Godot 4 (GDScript) starter project with
 * `mise_bridge.gd` Autoload, a starter 3D scene, tuning JSON, and HUD.
 */
export function scaffoldMinimalGodotStarter(
  targetDir: string,
  req: CreateProjectRequest,
  slug: string
): string[] {
  const created: string[] = [];
  const safeTitle = escapeGdString(req.title.trim() || slug);

  const writeIfMissing = (rel: string, content: string) => {
    const abs = path.join(targetDir, rel);
    if (fs.existsSync(abs)) return;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    writeFileAtomic(abs, content);
    created.push(rel);
  };

  writeIfMissing(
    'project.godot',
    `; Engine configuration file.
config_version=5

[application]

config/name="${safeTitle}"
run/main_scene="res://scenes/main.tscn"
config/features=PackedStringArray("4.4", "Forward Plus")

[autoload]

MiseBridge="*res://addons/mise_maker/mise_bridge.gd"

[rendering]

renderer/rendering_method="forward_plus"
`
  );

  writeIfMissing(
    'data/tuning.json',
    JSON.stringify(
      {
        move_speed: 5.5,
        jump_velocity: 6.2,
        gravity: 16.0,
        camera_fov: 50,
        light_energy: 2.2,
      },
      null,
      2
    ) + '\n'
  );

  writeIfMissing(
    'scenes/main.tscn',
    `[gd_scene load_steps=6 format=3]

[ext_resource type="Script" path="res://scripts/main.gd" id="1_main"]

[sub_resource type="ProceduralSkyMaterial" id="SkyMat_1"]
sky_top_color = Color(0.12, 0.16, 0.24, 1)
sky_horizon_color = Color(0.32, 0.36, 0.44, 1)

[sub_resource type="Sky" id="Sky_1"]
sky_material = SubResource("SkyMat_1")

[sub_resource type="Environment" id="Env_1"]
background_mode = 2
sky = SubResource("Sky_1")
ambient_light_source = 3

[sub_resource type="BoxMesh" id="FloorMesh_1"]
size = Vector3(12, 0.4, 12)

[sub_resource type="BoxMesh" id="PlayerMesh_1"]
size = Vector3(0.8, 1.4, 0.8)

[node name="Main" type="Node3D"]
script = ExtResource("1_main")

[node name="WorldEnvironment" type="WorldEnvironment" parent="."]
environment = SubResource("Env_1")

[node name="SunLight" type="DirectionalLight3D" parent="."]
transform = Transform3D(0.866025, -0.353553, 0.353553, 0, 0.707107, 0.707107, -0.5, -0.612372, 0.612372, 0, 8, 0)
shadow_enabled = true

[node name="Camera3D" type="Camera3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 0.819152, 0.573576, 0, -0.573576, 0.819152, 0, 6.5, 9.5)
fov = 50.0

[node name="Floor" type="MeshInstance3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, -0.2, 0)
mesh = SubResource("FloorMesh_1")

[node name="Hero" type="MeshInstance3D" parent="." groups=["player"]]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0.7, 0)
mesh = SubResource("PlayerMesh_1")

[node name="TorchLight" type="OmniLight3D" parent="."]
transform = Transform3D(1, 0, 0, 0, 1, 0, 0, 0, 1, 3.2, 1.8, -2.5)
light_color = Color(1, 0.65, 0.25, 1)
light_energy = 2.2
omni_range = 10.0

[node name="HUD" type="CanvasLayer" parent="."]

[node name="HintLabel" type="Label" parent="HUD"]
offset_left = 18.0
offset_top = 14.0
offset_right = 560.0
offset_bottom = 44.0
text = "${safeTitle} · WASD/Arrows move · \\\\ capture · F10 pause+capture"
`
  );

  writeIfMissing(
    'scripts/main.gd',
    `extends Node3D

var tuning: Dictionary = {
\t"move_speed": 5.5,
\t"camera_fov": 50.0,
\t"light_energy": 2.2,
}

@onready var hero: Node3D = $Hero
@onready var camera: Camera3D = $Camera3D
@onready var torch: OmniLight3D = $TorchLight

func _ready() -> void:
\t_load_tuning()
\tif has_node("/root/MiseBridge"):
\t\tvar bridge := get_node("/root/MiseBridge")
\t\tbridge.data_reload_requested.connect(_on_data_reload)
\t\tbridge.register_checkpoint("spawn", "Spawn Point", _cp_spawn, "main", "Reset hero to starting position")

func _cp_spawn(_target: Dictionary) -> void:
\tif hero != null:
\t\thero.position = Vector3(0, 0.7, 0)

func _load_tuning() -> void:
\tvar path := "res://data/tuning.json"
\tif not FileAccess.file_exists(path):
\t\treturn
\tvar text := FileAccess.get_file_as_string(path)
\tvar parsed: Variant = JSON.parse_string(text)
\tif typeof(parsed) == TYPE_DICTIONARY:
\t\ttuning = parsed as Dictionary
\t\tif camera != null and tuning.has("camera_fov"):
\t\t\tcamera.fov = float(tuning["camera_fov"])
\t\tif torch != null and tuning.has("light_energy"):
\t\t\ttorch.light_energy = float(tuning["light_energy"])

func _on_data_reload(_file_path: String) -> void:
\t_load_tuning()

func _process(delta: float) -> void:
\tif hero == null:
\t\treturn
\tvar dir := Vector3.ZERO
\tif Input.is_key_pressed(KEY_A) or Input.is_key_pressed(KEY_LEFT):
\t\tdir.x -= 1.0
\tif Input.is_key_pressed(KEY_D) or Input.is_key_pressed(KEY_RIGHT):
\t\tdir.x += 1.0
\tif Input.is_key_pressed(KEY_W) or Input.is_key_pressed(KEY_UP):
\t\tdir.z -= 1.0
\tif Input.is_key_pressed(KEY_S) or Input.is_key_pressed(KEY_DOWN):
\t\tdir.z += 1.0
\tif dir.length() > 0.0:
\t\tdir = dir.normalized()
\t\thero.position += dir * float(tuning.get("move_speed", 5.5)) * delta
`
  );

  const bridgeRes = scaffoldGodotBridge(targetDir, {
    projectSlug: slug,
    overwrite: false,
    registerAutoload: true,
  });
  created.push(...bridgeRes.created);

  return created;
}
