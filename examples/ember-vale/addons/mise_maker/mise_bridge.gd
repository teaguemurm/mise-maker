extends Node
## Zero-dependency Mise Maker dev bridge Autoload for Godot 4 (GDScript).
## Automatically connects when Mise Maker Studio is running locally; stays quiet offline.

signal live_transform_received(payload: Dictionary)
signal data_reload_requested(file_path: String)
signal debug_state_changed(state: Dictionary)
signal capture_completed(ok: bool, rel_path: String)
signal verify_jump_requested(target: Dictionary)
signal checkpoint_requested(checkpoint_id: String, target: Dictionary)

const DEFAULT_SIDE_CAR_HOST := "127.0.0.1"
const DEFAULT_SIDE_CAR_PORT := 4174

@export var sidecar_url: String = "http://127.0.0.1:4174"
@export var project_slug: String = "ember-vale"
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
	process_mode = Node.PROCESS_MODE_ALWAYS
	if not OS.is_debug_build():
		set_process(false)
		set_process_unhandled_input(false)
		return
	var env_url := OS.get_environment("MISE_MAKER_API_URL").strip_edges()
	var env_port := OS.get_environment("MISE_MAKER_API_PORT").strip_edges()
	if not env_url.is_empty():
		sidecar_url = env_url.trim_suffix("/")
	elif not env_port.is_empty() and env_port.is_valid_int():
		sidecar_url = "http://127.0.0.1:%s" % env_port
	_build_toast_overlay()
	var env_jump := OS.get_environment("MISE_VERIFY_TARGET").strip_edges()
	if not env_jump.is_empty():
		var parsed_jump: Variant = JSON.parse_string(env_jump)
		if typeof(parsed_jump) == TYPE_DICTIONARY:
			_consumed_boot_jump = true
			call_deferred("_execute_verify_jump", parsed_jump as Dictionary)
	_send_heartbeat()
	_connect_sse()

func _exit_tree() -> void:
	if _sse_client != null:
		_sse_client.close()
		_sse_client = null

func register_live_entity(entity_id: String, node: Node) -> void:
	if entity_id.is_empty() or node == null:
		return
	_live_entities[entity_id] = weakref(node)

func unregister_live_entity(entity_id: String) -> void:
	_live_entities.erase(entity_id)

func register_checkpoint(id: String, label: String, callback: Callable, scene: String = "", description: String = "") -> void:
	if id.strip_edges().is_empty():
		return
	var clean_id := id.strip_edges()
	if not _checkpoints.has(clean_id):
		_checkpoint_order.append(clean_id)
	_checkpoints[clean_id] = {
		"id": clean_id,
		"label": label if not label.strip_edges().is_empty() else clean_id,
		"callback": callback,
		"scene": scene.strip_edges(),
		"description": description.strip_edges(),
	}

func unregister_checkpoint(id: String) -> void:
	var clean_id := id.strip_edges()
	_checkpoints.erase(clean_id)
	_checkpoint_order.erase(clean_id)

func clear_checkpoints() -> void:
	_checkpoints.clear()
	_checkpoint_order.clear()

func request_next_review_point() -> void:
	_post_fire_and_forget("/api/game/verify-jump-next", { "autoStart": false })

func log_to_studio(level: String, message: String, source: String = "godot") -> void:
	if not OS.is_debug_build() or message.strip_edges().is_empty():
		return
	_log_batch.append({
		"stream": "godot",
		"level": level,
		"source": source,
		"message": message.left(1000),
	})
	if _log_batch.size() > 64:
		_log_batch.pop_front()

func log_warn(message: String, source: String = "godot") -> void:
	log_to_studio("warn", message, source)

func log_error(message: String, source: String = "godot") -> void:
	log_to_studio("error", message, source)

func _unhandled_input(event: InputEvent) -> void:
	if not (event is InputEventKey):
		return
	var key_ev := event as InputEventKey
	if not key_ev.pressed or key_ev.echo:
		return
	if key_ev.keycode == silent_hotkey or key_ev.physical_keycode == silent_hotkey:
		get_viewport().set_input_as_handled()
		capture_and_upload(false, "hotkey")
	elif key_ev.keycode == pause_hotkey or key_ev.physical_keycode == pause_hotkey:
		get_viewport().set_input_as_handled()
		capture_and_upload(true, "hotkey")
	elif key_ev.keycode == next_review_hotkey or key_ev.physical_keycode == next_review_hotkey:
		get_viewport().set_input_as_handled()
		request_next_review_point()

func _process(delta: float) -> void:
	var now_sec := Time.get_ticks_msec() / 1000.0
	if _toast_panel != null and _toast_panel.visible and now_sec >= _toast_until:
		_toast_panel.visible = false

	_frame_batch.append(delta * 1000.0)
	_perf_timer += delta
	if _perf_timer >= 1.0 and not _frame_batch.is_empty():
		_flush_perf_batch()
		_perf_timer = 0.0

	_heartbeat_timer += delta
	if _heartbeat_timer >= 1.2 and not _heartbeat_in_flight:
		_heartbeat_timer = 0.0
		_send_heartbeat()

	_log_timer += delta
	if _log_timer >= 0.6 and not _log_batch.is_empty():
		_log_timer = 0.0
		_flush_logs()

	_poll_sse(delta)

func _parse_sidecar_endpoint() -> Dictionary:
	var clean := sidecar_url.trim_suffix("/")
	var host := DEFAULT_SIDE_CAR_HOST
	var port := DEFAULT_SIDE_CAR_PORT
	var without_scheme := clean.replace("http://", "").replace("https://", "")
	var colon_idx := without_scheme.find(":")
	if colon_idx >= 0:
		host = without_scheme.left(colon_idx)
		var port_part := without_scheme.substr(colon_idx + 1).split("/")[0]
		var parsed_port := int(port_part)
		if parsed_port > 0:
			port = parsed_port
	elif not without_scheme.is_empty():
		host = without_scheme.split("/")[0]
	return { "host": host, "port": port }

func _connect_sse() -> void:
	if _sse_client != null:
		_sse_client.close()
	var ep := _parse_sidecar_endpoint()
	_sse_client = HTTPClient.new()
	var err := _sse_client.connect_to_host(str(ep["host"]), int(ep["port"]))
	if err != OK:
		_sse_state = 0
		_sse_retry_timer = 3.0
		return
	_sse_state = 1
	_sse_buffer = ""

func _poll_sse(delta: float) -> void:
	if _sse_state == 0:
		_sse_retry_timer -= delta
		if _sse_retry_timer <= 0.0:
			_connect_sse()
		return
	if _sse_client == null:
		_sse_state = 0
		_sse_retry_timer = 3.0
		return

	_sse_client.poll()
	var status := _sse_client.get_status()
	if status == HTTPClient.STATUS_DISCONNECTED or status == HTTPClient.STATUS_CANT_CONNECT or status == HTTPClient.STATUS_CANT_RESOLVE or status == HTTPClient.STATUS_CONNECTION_ERROR:
		_sse_client.close()
		_sse_state = 0
		_sse_retry_timer = 3.0
		return

	if _sse_state == 1 and status == HTTPClient.STATUS_CONNECTED:
		var err := _sse_client.request(HTTPClient.METHOD_GET, "/api/scene/events", ["Accept: text/event-stream"])
		if err != OK:
			_sse_client.close()
			_sse_state = 0
			_sse_retry_timer = 3.0
			return
		_sse_state = 2
		return

	if _sse_state == 2 and _sse_client.has_response():
		var code := _sse_client.get_response_code()
		if code >= 200 and code < 300:
			_sse_state = 3
		else:
			_sse_client.close()
			_sse_state = 0
			_sse_retry_timer = 3.0
		return

	if _sse_state == 3 and status == HTTPClient.STATUS_BODY:
		var chunk := _sse_client.read_response_body_chunk()
		if chunk.is_empty():
			return
		_sse_buffer += chunk.get_string_from_utf8()
		while true:
			var split_idx := _sse_buffer.find("\n\n")
			if split_idx < 0:
				break
			var raw_event := _sse_buffer.left(split_idx)
			_sse_buffer = _sse_buffer.substr(split_idx + 2)
			for line in raw_event.split("\n"):
				var trimmed := line.strip_edges()
				if trimmed.begins_with("data:"):
					var json_str := trimmed.substr(5).strip_edges()
					var parsed: Variant = JSON.parse_string(json_str)
					if typeof(parsed) == TYPE_DICTIONARY:
						_handle_scene_event(parsed as Dictionary)

func _handle_scene_event(ev: Dictionary) -> void:
	var ev_type := str(ev.get("type", ""))
	if ev_type == "transform":
		_apply_live_transform(ev)
		live_transform_received.emit(ev)
	elif ev_type == "data_saved" or ev_type == "external_file_changed":
		var file_path := str(ev.get("path", ev.get("file", "")))
		if not file_path.is_empty():
			data_reload_requested.emit(file_path)
	elif ev_type == "live_command":
		_handle_live_command(ev)

func _handle_live_command(cmd: Dictionary) -> void:
	var method := str(cmd.get("method", ""))
	var params: Dictionary = {}
	if typeof(cmd.get("params")) == TYPE_DICTIONARY:
		params = cmd["params"] as Dictionary
	if method == "mise/snap_capture":
		var now_ms := Time.get_ticks_msec()
		if now_ms - _last_studio_snap_ms < 1500:
			return
		_last_studio_snap_ms = now_ms
		var should_pause := bool(params.get("pause", false))
		capture_and_upload(should_pause, "studio")
	elif method == "mise/set_debug":
		if params.has("paused"):
			get_tree().paused = bool(params["paused"])
		if params.has("show_gizmos"):
			show_gizmos = bool(params["show_gizmos"])
		if params.has("god_mode"):
			god_mode = bool(params["god_mode"])
		debug_state_changed.emit({
			"paused": get_tree().paused,
			"show_gizmos": show_gizmos,
			"god_mode": god_mode,
		})
	elif method == "mise/reload_data" or method == "mise/data_saved":
		data_reload_requested.emit(str(params.get("path", params.get("file", ""))))
	elif method == "mise/set_transform":
		_apply_live_transform(params)
		live_transform_received.emit(params)
	elif method == "mise/jump_to":
		_execute_verify_jump(params)
	elif method == "mise/teleport_player":
		_apply_player_teleport(params)
	elif method == "mise/teleport_camera":
		_apply_camera_pose(params)

func _find_player_node() -> Node:
	var players := get_tree().get_nodes_in_group("player")
	if not players.is_empty():
		return players[0]
	for key in ["player", "hero_spawn", "hero"]:
		if _live_entities.has(key):
			var wr: WeakRef = _live_entities[key] as WeakRef
			var ref_node: Node = wr.get_ref() as Node if wr != null else null
			if ref_node != null:
				return ref_node
	var cur := get_tree().current_scene
	if cur != null:
		var found := cur.find_child("Hero", true, false)
		if found == null:
			found = cur.find_child("Player", true, false)
		return found
	return null

func _search_tscn_recursive(dir_path: String, target_base: String) -> String:
	var dir := DirAccess.open(dir_path)
	if dir == null:
		return ""
	dir.list_dir_begin()
	var entry := dir.get_next()
	while not entry.is_empty():
		if not entry.begins_with("."):
			var full := dir_path.path_join(entry)
			if dir.current_is_dir():
				var sub := _search_tscn_recursive(full, target_base)
				if not sub.is_empty():
					dir.list_dir_end()
					return sub
			elif entry.get_extension().to_lower() == "tscn" and entry.get_basename().to_lower() == target_base:
				dir.list_dir_end()
				return full
		entry = dir.get_next()
	dir.list_dir_end()
	return ""

func _resolve_scene_path(raw_scene: String) -> String:
	var clean := raw_scene.strip_edges()
	if clean.is_empty():
		return ""
	if clean.begins_with("res://") and ResourceLoader.exists(clean):
		return clean
	var candidates := [
		"res://" + clean.trim_prefix("/"),
		"res://scenes/" + clean.trim_prefix("/"),
		"res://scenes/" + clean.get_basename() + ".tscn",
		"res://" + clean.get_basename() + ".tscn",
	]
	for cand in candidates:
		if ResourceLoader.exists(cand):
			return cand
	return _search_tscn_recursive("res://scenes", clean.get_file().get_basename().to_lower())

func _apply_player_teleport(params: Dictionary) -> void:
	var player := _find_player_node()
	if player == null:
		return
	var pos: Variant = params.get("position")
	var has_x := params.has("x")
	var has_y := params.has("y")
	if player is Node3D:
		var p3 := player as Node3D
		if typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 3:
			var arr := pos as Array
			p3.global_position = Vector3(float(arr[0]), float(arr[1]), float(arr[2]))
		elif typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 2:
			var arr2 := pos as Array
			p3.global_position = Vector3(float(arr2[0]), p3.global_position.y, float(arr2[1]))
		elif has_x and has_y:
			var z_val := float(params.get("z", params.get("y", p3.global_position.z)))
			var y_val := float(params.get("y", p3.global_position.y)) if params.has("z") else p3.global_position.y
			p3.global_position = Vector3(float(params["x"]), y_val, z_val)
		if player is CharacterBody3D:
			(player as CharacterBody3D).velocity = Vector3.ZERO
	elif player is Node2D:
		var p2 := player as Node2D
		if typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 2:
			var arr2d := pos as Array
			p2.global_position = Vector2(float(arr2d[0]), float(arr2d[1]))
		elif has_x and has_y:
			p2.global_position = Vector2(float(params["x"]), float(params["y"]))
		if player is CharacterBody2D:
			(player as CharacterBody2D).velocity = Vector2.ZERO

func _apply_camera_pose(params: Dictionary) -> void:
	var vp := get_viewport()
	var cam3 := vp.get_camera_3d()
	if cam3 != null:
		var pos: Variant = params.get("position")
		if typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 3:
			var p := pos as Array
			cam3.global_position = Vector3(float(p[0]), float(p[1]), float(p[2]))
		var rot: Variant = params.get("rotation")
		if typeof(rot) == TYPE_ARRAY and (rot as Array).size() >= 3:
			var r := rot as Array
			cam3.global_rotation_degrees = Vector3(float(r[0]), float(r[1]), float(r[2]))
		elif typeof(params.get("target")) == TYPE_ARRAY and (params["target"] as Array).size() >= 3:
			var t := params["target"] as Array
			var look_pt := Vector3(float(t[0]), float(t[1]), float(t[2]))
			if cam3.global_position.distance_squared_to(look_pt) > 0.0001:
				cam3.look_at(look_pt, Vector3.UP)
		if params.has("fov"):
			cam3.fov = clampf(float(params["fov"]), 10.0, 140.0)
		return
	var cam2 := vp.get_camera_2d()
	if cam2 != null:
		if params.has("x") and params.has("y"):
			cam2.global_position = Vector2(float(params["x"]), float(params["y"]))
		if params.has("zoom"):
			var z := maxf(0.05, float(params["zoom"]))
			cam2.zoom = Vector2(z, z)

func _execute_verify_jump(target: Dictionary) -> void:
	if _jumping:
		return
	_jumping = true
	var want_scene := str(target.get("scene", "")).strip_edges()
	if not want_scene.is_empty():
		var resolved_scene := _resolve_scene_path(want_scene)
		var cur_scene := get_tree().current_scene
		var cur_path := cur_scene.scene_file_path if cur_scene != null else ""
		if not resolved_scene.is_empty() and resolved_scene != cur_path:
			var err := get_tree().change_scene_to_file(resolved_scene)
			if err == OK:
				await get_tree().process_frame
				await get_tree().process_frame

	var cp_id := str(target.get("checkpoint", "")).strip_edges()
	if not cp_id.is_empty() and _checkpoints.has(cp_id):
		var cp_info: Dictionary = _checkpoints[cp_id] as Dictionary
		var cb: Variant = cp_info.get("callback")
		if cb is Callable and (cb as Callable).is_valid():
			var fn := cb as Callable
			if fn.get_argument_count() == 0:
				fn.call()
			else:
				fn.call(target)
		checkpoint_requested.emit(cp_id, target)

	if target.has("position") and typeof(target["position"]) == TYPE_ARRAY:
		_apply_player_teleport({ "position": target["position"] })

	if target.has("camera") and typeof(target["camera"]) == TYPE_DICTIONARY:
		_apply_camera_pose(target["camera"] as Dictionary)

	verify_jump_requested.emit(target)

	var rpc_val: Variant = target.get("rpc")
	if typeof(rpc_val) == TYPE_DICTIONARY:
		var rpc_dict := rpc_val as Dictionary
		var rpc_method := str(rpc_dict.get("method", ""))
		if rpc_method.begins_with("mise/") and rpc_method != "mise/jump_to":
			_handle_live_command({ "method": rpc_method, "params": rpc_dict.get("params", {}) })

	var state_val: Variant = target.get("state")
	var keep_paused := typeof(state_val) == TYPE_DICTIONARY and bool((state_val as Dictionary).get("paused", false))
	if not keep_paused and get_tree().paused:
		get_tree().paused = false

	DisplayServer.window_move_to_foreground()
	var toast_title := "Verify Jump"
	if target.has("review_index") and target.has("review_total"):
		toast_title = "Review %s/%s" % [str(target["review_index"]), str(target["review_total"])]
	var toast_sub := str(target.get("label", cp_id if not cp_id.is_empty() else _get_scene_label()))
	_show_toast(toast_title, toast_sub)
	_jumping = false
	if not _heartbeat_in_flight:
		_send_heartbeat()

func _apply_live_transform(payload: Dictionary) -> void:
	var entity_id := str(payload.get("entityId", ""))
	if entity_id.is_empty():
		return
	var target: Node = null
	if _live_entities.has(entity_id):
		var wr: WeakRef = _live_entities[entity_id] as WeakRef
		target = wr.get_ref() as Node if wr != null else null
	if target == null:
		target = _find_node_by_entity_id(get_tree().current_scene, entity_id)
	if target == null:
		return
	var pos: Variant = payload.get("position")
	var rot: Variant = payload.get("rotation")
	var scl: Variant = payload.get("scale")
	if target is Node3D:
		var n3 := target as Node3D
		if typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 3:
			var p := pos as Array
			n3.position = Vector3(float(p[0]), float(p[1]), float(p[2]))
		if typeof(rot) == TYPE_ARRAY and (rot as Array).size() >= 3:
			var r := rot as Array
			n3.rotation_degrees = Vector3(float(r[0]), float(r[1]), float(r[2]))
		if typeof(scl) == TYPE_ARRAY and (scl as Array).size() >= 3:
			var s := scl as Array
			n3.scale = Vector3(float(s[0]), float(s[1]), float(s[2]))
	elif target is Node2D:
		var n2 := target as Node2D
		if typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 2:
			var p2 := pos as Array
			n2.position = Vector2(float(p2[0]), float(p2[1]))
		if typeof(rot) == TYPE_ARRAY and (rot as Array).size() >= 3:
			n2.rotation_degrees = float((rot as Array)[2])
		if typeof(scl) == TYPE_ARRAY and (scl as Array).size() >= 2:
			var s2 := scl as Array
			n2.scale = Vector2(float(s2[0]), float(s2[1]))

func _find_node_by_entity_id(root: Node, entity_id: String) -> Node:
	if root == null:
		return null
	if root.has_meta("mise_entity_id") and str(root.get_meta("mise_entity_id")) == entity_id:
		return root
	if root.name == entity_id:
		return root
	for child in root.get_children():
		var found := _find_node_by_entity_id(child, entity_id)
		if found != null:
			return found
	return null

func _get_scene_label() -> String:
	var cur := get_tree().current_scene
	if cur == null:
		return project_slug
	if not cur.scene_file_path.is_empty():
		return cur.scene_file_path.get_file().get_basename()
	return cur.name

func _collect_camera_meta() -> Dictionary:
	var vp := get_viewport()
	var cam3 := vp.get_camera_3d()
	if cam3 != null:
		var p := cam3.global_position
		var r := cam3.global_rotation_degrees
		return {
			"position": [snappedf(p.x, 0.01), snappedf(p.y, 0.01), snappedf(p.z, 0.01)],
			"rotation": [snappedf(r.x, 0.1), snappedf(r.y, 0.1), snappedf(r.z, 0.1)],
			"fov": snappedf(cam3.fov, 0.1),
			"zoom": 1.0,
		}
	var cam2 := vp.get_camera_2d()
	if cam2 != null:
		var p2 := cam2.global_position
		return {
			"x": snappedf(p2.x, 0.1),
			"y": snappedf(p2.y, 0.1),
			"zoom": snappedf(cam2.zoom.x, 0.01),
		}
	return { "x": 0.0, "y": 0.0, "zoom": 1.0 }

func _collect_player_meta() -> Dictionary:
	var players := get_tree().get_nodes_in_group("player")
	var player: Node = players[0] if not players.is_empty() else null
	if player == null:
		var cur := get_tree().current_scene
		if cur != null:
			player = cur.find_child("Hero", true, false)
			if player == null:
				player = cur.find_child("Player", true, false)
	if player is Node3D:
		var p := (player as Node3D).global_position
		return {
			"x": snappedf(p.x, 0.01),
			"y": snappedf(p.z, 0.01),
			"elevation": snappedf(p.y, 0.01),
			"world_pos": [snappedf(p.x, 0.01), snappedf(p.y, 0.01), snappedf(p.z, 0.01)],
			"state": "active",
		}
	elif player is Node2D:
		var p2 := (player as Node2D).global_position
		return {
			"x": snappedf(p2.x, 0.1),
			"y": snappedf(p2.y, 0.1),
			"elevation": 0.0,
			"state": "active",
		}
	return {}

func capture_and_upload(pause: bool = false, source: String = "hotkey") -> void:
	if _capturing:
		return
	_capturing = true
	if pause:
		get_tree().paused = true
	var was_toast_vis := _toast_panel != null and _toast_panel.visible
	if _toast_panel != null:
		_toast_panel.visible = false

	await RenderingServer.frame_post_draw
	var vp := get_viewport()
	var img := vp.get_texture().get_image()
	if img == null:
		_capturing = false
		capture_completed.emit(false, "")
		return
	if max_capture_width > 0 and img.get_width() > max_capture_width:
		var ratio := float(max_capture_width) / float(img.get_width())
		img.resize(max_capture_width, maxi(1, int(round(img.get_height() * ratio))), Image.INTERPOLATE_BILINEAR)

	var png_bytes := img.save_png_to_buffer()
	var b64 := Marshalls.raw_to_base64(png_bytes)
	var scene_label := _get_scene_label()
	var cam_meta := _collect_camera_meta()
	var player_meta := _collect_player_meta()
	var entities: Array = []
	for group_name in ["enemy", "npc", "interactable"]:
		for node in get_tree().get_nodes_in_group(group_name):
			if node is Node3D:
				var ep := (node as Node3D).global_position
				entities.append({ "id": node.name, "kind": group_name, "x": snappedf(ep.x, 0.01), "y": snappedf(ep.z, 0.01), "z": snappedf(ep.y, 0.01) })
			elif node is Node2D:
				var ep2 := (node as Node2D).global_position
				entities.append({ "id": node.name, "kind": group_name, "x": snappedf(ep2.x, 0.1), "y": snappedf(ep2.y, 0.1) })

	var meta := {
		"engine": "Godot " + str(Engine.get_version_info().get("string", "4")),
		"source": source,
		"paused_on_capture": pause,
		"scene": scene_label,
		"level_id": scene_label,
		"viewport": { "width": img.get_width(), "height": img.get_height() },
		"camera": cam_meta,
		"entities": entities,
		"extra": { "fps": Engine.get_frames_per_second() },
	}
	if not player_meta.is_empty():
		meta["player"] = player_meta

	var payload := {
		"project": project_slug,
		"namePrefix": scene_label,
		"pngBase64": "data:image/png;base64," + b64,
		"meta": meta,
	}

	if was_toast_vis and _toast_panel != null:
		_toast_panel.visible = true

	var req := HTTPRequest.new()
	req.timeout = 4.0
	add_child(req)
	req.request_completed.connect(func(result: int, code: int, _headers: PackedStringArray, body: PackedByteArray) -> void:
		req.queue_free()
		_capturing = false
		if result == HTTPRequest.RESULT_SUCCESS and code >= 200 and code < 300:
			var rel := ""
			var parsed: Variant = JSON.parse_string(body.get_string_from_utf8())
			if typeof(parsed) == TYPE_DICTIONARY:
				rel = str((parsed as Dictionary).get("rel", ""))
			_show_toast("Capture saved", rel if not rel.is_empty() else scene_label)
			capture_completed.emit(true, rel)
		elif write_disk_fallback_when_offline:
			var disk_rel := _save_capture_to_disk(scene_label, png_bytes, meta)
			if not disk_rel.is_empty():
				_show_toast("Capture saved (local)", disk_rel)
				capture_completed.emit(true, disk_rel)
			else:
				capture_completed.emit(false, "")
		else:
			capture_completed.emit(false, "")
	)
	var err := req.request(
		sidecar_url.trim_suffix("/") + "/api/captures/ingest",
		["Content-Type: application/json"],
		HTTPClient.METHOD_POST,
		JSON.stringify(payload)
	)
	if err != OK:
		req.queue_free()
		_capturing = false
		if write_disk_fallback_when_offline:
			var fallback_rel := _save_capture_to_disk(scene_label, png_bytes, meta)
			capture_completed.emit(not fallback_rel.is_empty(), fallback_rel)
		else:
			capture_completed.emit(false, "")

func _save_capture_to_disk(scene_label: String, png_bytes: PackedByteArray, meta: Dictionary) -> String:
	var dir_abs := ProjectSettings.globalize_path("res://docs/captures")
	DirAccess.make_dir_recursive_absolute(dir_abs)
	var stamp := Time.get_datetime_string_from_system(true).replace(":", "-").replace("T", "_")
	var file_name := "%s_%s.png" % [scene_label, stamp]
	var png_path := dir_abs.path_join(file_name)
	var f := FileAccess.open(png_path, FileAccess.WRITE)
	if f == null:
		return ""
	f.store_buffer(png_bytes)
	f.close()
	var mf := FileAccess.open(dir_abs.path_join("%s_%s.meta.json" % [scene_label, stamp]), FileAccess.WRITE)
	if mf != null:
		mf.store_string(JSON.stringify(meta, "  "))
		mf.close()
	return file_name

func _collect_checkpoints_payload() -> Array:
	var out: Array = []
	for cp_id in _checkpoint_order:
		if not _checkpoints.has(cp_id):
			continue
		var cp: Dictionary = _checkpoints[cp_id] as Dictionary
		var entry := {
			"id": str(cp.get("id", cp_id)),
			"label": str(cp.get("label", cp_id)),
		}
		var sc := str(cp.get("scene", ""))
		if not sc.is_empty():
			entry["scene"] = sc
		var desc := str(cp.get("description", ""))
		if not desc.is_empty():
			entry["description"] = desc
		out.append(entry)
	return out

func _send_heartbeat() -> void:
	_heartbeat_in_flight = true
	var scene_label := _get_scene_label()
	var payload := {
		"project": project_slug,
		"engine": "godot",
		"level_id": scene_label,
		"paused": get_tree().paused,
		"show_gizmos": show_gizmos,
		"god_mode": god_mode,
		"capabilities": ["snap_capture", "pause", "debug_overlays", "god_mode", "reload_data", "jump_to", "teleport_player", "teleport_camera"],
		"checkpoints": _collect_checkpoints_payload(),
		"camera": _collect_camera_meta(),
	}
	if _consumed_boot_jump:
		payload["consumed_boot_jump"] = true
	var player_meta := _collect_player_meta()
	if not player_meta.is_empty():
		payload["player"] = player_meta
	var req := HTTPRequest.new()
	req.timeout = 2.0
	add_child(req)
	req.request_completed.connect(func(result: int, code: int, _headers: PackedStringArray, body: PackedByteArray) -> void:
		req.queue_free()
		_heartbeat_in_flight = false
		if result != HTTPRequest.RESULT_SUCCESS or code < 200 or code >= 300:
			return
		var parsed: Variant = JSON.parse_string(body.get_string_from_utf8())
		if typeof(parsed) != TYPE_DICTIONARY:
			return
		var dict := parsed as Dictionary
		if typeof(dict.get("capture")) == TYPE_DICTIONARY:
			var cap := dict["capture"] as Dictionary
			var s_key := str(cap.get("silentHotkey", ""))
			var p_key := str(cap.get("pauseHotkey", ""))
			if not s_key.is_empty():
				var mapped_s := _map_js_key(s_key)
				if mapped_s != KEY_NONE:
					silent_hotkey = mapped_s
			if not p_key.is_empty():
				var mapped_p := _map_js_key(p_key)
				if mapped_p != KEY_NONE:
					pause_hotkey = mapped_p
		if typeof(dict.get("commands")) == TYPE_ARRAY:
			for cmd in (dict["commands"] as Array):
				if typeof(cmd) == TYPE_DICTIONARY:
					_handle_live_command(cmd as Dictionary)
	)
	var err := req.request(
		sidecar_url.trim_suffix("/") + "/api/game/live-state",
		["Content-Type: application/json"],
		HTTPClient.METHOD_POST,
		JSON.stringify(payload)
	)
	if err != OK:
		req.queue_free()
		_heartbeat_in_flight = false

func _flush_perf_batch() -> void:
	var frames: Array = []
	for ms in _frame_batch:
		frames.append({ "frame_ms": snappedf(ms, 0.01) })
	_frame_batch.clear()
	var payload := {
		"project": project_slug,
		"engine": "godot",
		"scene": _get_scene_label(),
		"frames": frames,
	}
	_post_fire_and_forget("/api/perf/ingest", payload)

func _flush_logs() -> void:
	var entries := _log_batch.duplicate()
	_log_batch.clear()
	_post_fire_and_forget("/api/game/logs/ingest", { "entries": entries })

func _post_fire_and_forget(route: String, payload: Dictionary) -> void:
	var req := HTTPRequest.new()
	req.timeout = 2.0
	add_child(req)
	req.request_completed.connect(func(_r: int, _c: int, _h: PackedStringArray, _b: PackedByteArray) -> void:
		req.queue_free()
	)
	var err := req.request(
		sidecar_url.trim_suffix("/") + route,
		["Content-Type: application/json"],
		HTTPClient.METHOD_POST,
		JSON.stringify(payload)
	)
	if err != OK:
		req.queue_free()

func _map_js_key(code: String) -> Key:
	match code:
		"Backslash": return KEY_BACKSLASH
		"F9": return KEY_F9
		"F10": return KEY_F10
		"F11": return KEY_F11
		"F12": return KEY_F12
		_: return KEY_NONE

func _build_toast_overlay() -> void:
	if not show_capture_popup:
		return
	_toast_layer = CanvasLayer.new()
	_toast_layer.layer = 128
	add_child(_toast_layer)
	_toast_panel = PanelContainer.new()
	_toast_panel.visible = false
	_toast_panel.set_anchors_preset(Control.PRESET_TOP_RIGHT)
	_toast_panel.offset_left = -280
	_toast_panel.offset_top = 16
	_toast_panel.offset_right = -16
	_toast_panel.offset_bottom = 68
	var style := StyleBoxFlat.new()
	style.bg_color = Color(0.095, 0.09, 0.082, 0.92)
	style.border_color = Color(0.95, 0.76, 0.25, 0.65)
	style.set_border_width_all(1)
	style.set_corner_radius_all(6)
	style.content_margin_left = 12
	style.content_margin_right = 12
	style.content_margin_top = 8
	style.content_margin_bottom = 8
	_toast_panel.add_theme_stylebox_override("panel", style)
	var vbox := VBoxContainer.new()
	_toast_title = Label.new()
	_toast_title.add_theme_font_size_override("font_size", 13)
	_toast_title.add_theme_color_override("font_color", Color(0.96, 0.94, 0.88))
	_toast_sub = Label.new()
	_toast_sub.add_theme_font_size_override("font_size", 11)
	_toast_sub.add_theme_color_override("font_color", Color(0.75, 0.74, 0.70))
	vbox.add_child(_toast_title)
	vbox.add_child(_toast_sub)
	_toast_panel.add_child(vbox)
	_toast_layer.add_child(_toast_panel)

func _show_toast(title: String, subtitle: String) -> void:
	if not show_capture_popup or _toast_panel == null:
		return
	_toast_title.text = title
	_toast_sub.text = subtitle
	_toast_panel.visible = true
	_toast_until = Time.get_ticks_msec() / 1000.0 + 2.4
