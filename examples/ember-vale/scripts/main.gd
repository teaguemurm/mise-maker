extends Node3D
## Ember Vale — 2.5D Hybrid Godot 4 (GDScript) demo showcasing:
## - 3D Kenney .glb courtyard authored in scenes/main.tscn (read directly by Mise Maker)
## - 2D pixel-art Sprite3D billboards (Hero, AshKnight, EmberShrine) moving in 3D space
## - Live-editable data/scenes/encounters.json synced via MiseBridge SSE + data/tuning.json hot reload

const DEFAULT_TUNING := {
	"hero_speed": 4.6,
	"jump_velocity": 6.4,
	"gravity": 17.0,
	"camera_fov": 46.0,
	"torch_energy": 2.6,
	"knight_patrol_speed": 1.6,
	"knight_patrol_span": 2.2,
}

var tuning: Dictionary = DEFAULT_TUNING.duplicate()
var _hero_vel_y: float = 0.0
var _hero_base_y: float = 0.72
var _anim_time: float = 0.0
var _patrol_time: float = 0.0
var _knight_anchor_x: float = 2.1
var _shrines_lit: int = 0
var _live_spawned: Dictionary = {}

@onready var hero: Sprite3D = $Hero
@onready var knight: Sprite3D = $AshKnight
@onready var shrine: Sprite3D = $EmberShrine
@onready var camera: Camera3D = $Camera3D
@onready var torch_west: OmniLight3D = $Courtyard/TorchWest
@onready var torch_east: OmniLight3D = $Courtyard/TorchEast
@onready var torch_shrine: OmniLight3D = $Courtyard/TorchShrine
@onready var status_label: Label = $HUD/BannerPanel/BannerVBox/StatusLabel

var _sfx_jump: AudioStreamPlayer
var _sfx_pickup: AudioStreamPlayer
var _sfx_slash: AudioStreamPlayer

func _ready() -> void:
	_hero_base_y = hero.position.y if hero != null else 0.72
	_knight_anchor_x = knight.position.x if knight != null else 2.1
	_setup_audio()
	_load_tuning()
	_load_encounters()
	if has_node("/root/MiseBridge"):
		var bridge := get_node("/root/MiseBridge")
		bridge.register_live_entity("hero_spawn", hero)
		bridge.register_live_entity("ash_knight_1", knight)
		bridge.register_live_entity("ember_shrine", shrine)
		bridge.data_reload_requested.connect(_on_data_reload)
		bridge.live_transform_received.connect(_on_live_transform)
		bridge.verify_jump_requested.connect(_on_verify_jump)
		bridge.register_checkpoint("courtyard_spawn", "Courtyard Entrance", _cp_courtyard_spawn, "main", "Hero at spawn with shrine unlit")
		bridge.register_checkpoint("knight_patrol", "Ash Knight Patrol", _cp_knight_patrol, "main", "Hero facing the patrolling Ash Knight")
		bridge.register_checkpoint("ember_shrine", "Ember Shrine Approach", _cp_ember_shrine, "main", "Hero one step away from igniting the shrine")
		bridge.register_checkpoint("shrine_ignited", "Shrine Ignited State", _cp_shrine_ignited, "main", "Shrine already lit with updated HUD banner")

func _cp_courtyard_spawn(_target: Dictionary) -> void:
	_shrines_lit = 0
	_hero_vel_y = 0.0
	if hero != null:
		hero.position = Vector3(-2.1, _hero_base_y, 1.4)
	if status_label != null:
		status_label.text = "Courtyard · WASD move · \\ capture · F8 next review · F10 pause+capture"

func _cp_knight_patrol(_target: Dictionary) -> void:
	_hero_vel_y = 0.0
	if hero != null and knight != null:
		hero.position = Vector3(_knight_anchor_x - 1.6, _hero_base_y, knight.position.z)
		hero.flip_h = false

func _cp_ember_shrine(_target: Dictionary) -> void:
	_shrines_lit = 0
	_hero_vel_y = 0.0
	if hero != null and shrine != null:
		hero.position = Vector3(shrine.position.x - 1.8, _hero_base_y, shrine.position.z + 0.4)
		hero.flip_h = false
	if status_label != null:
		status_label.text = "Step east to ignite the Ember Shrine!"

func _cp_shrine_ignited(_target: Dictionary) -> void:
	_shrines_lit = 1
	_hero_vel_y = 0.0
	if hero != null and shrine != null:
		hero.position = Vector3(shrine.position.x - 0.85, _hero_base_y, shrine.position.z + 0.5)
	if status_label != null:
		status_label.text = "Shrine ignited! · WASD move · \\ capture · F8 next review · F10 pause+capture"

func _on_verify_jump(target: Dictionary) -> void:
	_hero_vel_y = 0.0
	var state_val: Variant = target.get("state")
	if typeof(state_val) == TYPE_DICTIONARY:
		var st := state_val as Dictionary
		if st.has("shrines_lit"):
			_shrines_lit = int(st["shrines_lit"])
			if status_label != null and _shrines_lit > 0:
				status_label.text = "Shrine ignited! · WASD move · \\ capture · F8 next review · F10 pause+capture"

func _setup_audio() -> void:
	_sfx_jump = _make_player("res://assets/audio/jump.ogg")
	_sfx_pickup = _make_player("res://assets/audio/coin_pickup.ogg")
	_sfx_slash = _make_player("res://assets/audio/sword_slash.ogg")

func _make_player(res_path: String) -> AudioStreamPlayer:
	var p := AudioStreamPlayer.new()
	if ResourceLoader.exists(res_path):
		p.stream = load(res_path)
	add_child(p)
	return p

func _load_tuning() -> void:
	var path := "res://data/tuning.json"
	if not FileAccess.file_exists(path):
		return
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	if typeof(parsed) != TYPE_DICTIONARY:
		return
	var d := parsed as Dictionary
	for k in d.keys():
		tuning[k] = d[k]
	if camera != null and tuning.has("camera_fov"):
		camera.fov = float(tuning["camera_fov"])
	if tuning.has("torch_energy"):
		var e := float(tuning["torch_energy"])
		if torch_west != null:
			torch_west.light_energy = e
		if torch_east != null:
			torch_east.light_energy = e * 0.92
		if torch_shrine != null:
			torch_shrine.light_energy = e * 0.78

func _load_encounters() -> void:
	var path := "res://data/scenes/encounters.json"
	if not FileAccess.file_exists(path):
		return
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	if typeof(parsed) != TYPE_DICTIONARY:
		return
	var dict := parsed as Dictionary
	var objs: Variant = dict.get("objects")
	if typeof(objs) != TYPE_ARRAY:
		return
	for item in (objs as Array):
		if typeof(item) != TYPE_DICTIONARY:
			continue
		var obj := item as Dictionary
		var id := str(obj.get("id", ""))
		var pos: Variant = obj.get("position")
		if typeof(pos) != TYPE_ARRAY or (pos as Array).size() < 3:
			continue
		var p := pos as Array
		var v := Vector3(float(p[0]), float(p[1]), float(p[2]))
		if id == "hero_spawn" and hero != null:
			hero.position = v
			_hero_base_y = v.y
		elif id == "ash_knight_1" and knight != null:
			knight.position = v
			_knight_anchor_x = v.x
		elif id == "ember_shrine" and shrine != null:
			shrine.position = v
		elif not id.is_empty() and not _live_spawned.has(id):
			_live_spawned[id] = true

func _on_data_reload(file_path: String) -> void:
	if file_path.contains("tuning"):
		_load_tuning()
	elif file_path.contains("encounters"):
		_load_encounters()

func _on_live_transform(payload: Dictionary) -> void:
	var entity_id := str(payload.get("entityId", ""))
	var pos: Variant = payload.get("position")
	if entity_id == "ash_knight_1" and typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 3:
		_knight_anchor_x = float((pos as Array)[0])
	elif entity_id == "hero_spawn" and typeof(pos) == TYPE_ARRAY and (pos as Array).size() >= 3:
		_hero_base_y = float((pos as Array)[1])

func _process(delta: float) -> void:
	_anim_time += delta
	_patrol_time += delta
	_update_hero(delta)
	_update_knight()
	_check_shrine_interact()

func _update_hero(delta: float) -> void:
	if hero == null:
		return
	var dir := Vector3.ZERO
	if Input.is_key_pressed(KEY_A) or Input.is_key_pressed(KEY_LEFT):
		dir.x -= 1.0
		hero.flip_h = true
	if Input.is_key_pressed(KEY_D) or Input.is_key_pressed(KEY_RIGHT):
		dir.x += 1.0
		hero.flip_h = false
	if Input.is_key_pressed(KEY_W) or Input.is_key_pressed(KEY_UP):
		dir.z -= 1.0
	if Input.is_key_pressed(KEY_S) or Input.is_key_pressed(KEY_DOWN):
		dir.z += 1.0

	var moving := dir.length() > 0.0
	if moving:
		dir = dir.normalized()
		hero.position += dir * float(tuning.get("hero_speed", 4.6)) * delta
		hero.position.x = clampf(hero.position.x, -4.6, 4.6)
		hero.position.z = clampf(hero.position.z, -3.8, 4.0)

	var on_ground := hero.position.y <= _hero_base_y + 0.001
	if on_ground and Input.is_key_pressed(KEY_SPACE):
		_hero_vel_y = float(tuning.get("jump_velocity", 6.4))
		if _sfx_jump != null and _sfx_jump.stream != null:
			_sfx_jump.play()
	elif not on_ground or _hero_vel_y > 0.0:
		_hero_vel_y -= float(tuning.get("gravity", 17.0)) * delta
		hero.position.y += _hero_vel_y * delta
		if hero.position.y <= _hero_base_y:
			hero.position.y = _hero_base_y
			_hero_vel_y = 0.0

	if not on_ground:
		hero.frame = 2
	elif moving:
		hero.frame = int(floor(_anim_time * 8.0)) % 2
	else:
		hero.frame = int(floor(_anim_time * 3.0)) % 2

func _update_knight() -> void:
	if knight == null:
		return
	var speed := float(tuning.get("knight_patrol_speed", 1.6))
	var span := float(tuning.get("knight_patrol_span", 2.2))
	var offset := sin(_patrol_time * speed) * span * 0.5
	knight.position.x = _knight_anchor_x + offset
	knight.flip_h = cos(_patrol_time * speed) < 0.0
	knight.frame = int(floor(_anim_time * 5.0)) % 2

func _check_shrine_interact() -> void:
	if hero == null or shrine == null:
		return
	if hero.position.distance_to(shrine.position) < 1.25 and _shrines_lit == 0:
		_shrines_lit = 1
		if _sfx_pickup != null and _sfx_pickup.stream != null:
			_sfx_pickup.play()
		if status_label != null:
			status_label.text = "Shrine ignited! · WASD move · \\ capture · F10 pause+capture"
