# Driftline (Unity 6) — Game Design Document

## Core Loop
**Driftline** is a bright, responsive 3D arcade circuit racer built in **Unity 6 (`6000.3.10f1`)** with CC0 Kenney Car Kit & Racing Kit assets. Players chain controlled drifts through coastal sweepers and hairpins, hit boost pads on straightaways, and chase clean 3-lap records against Rival GT AI racers.

## Unity + Mise Maker Companion Workflow
- **World & Scene (Read-Only Unity Mirror):** `MiseSceneSync.cs` exports `Assets/StreamingAssets/Scenes/CoastalCircuit.scene.json` whenever `CoastalCircuit.unity` is saved in Unity. Orbit the full 3D circuit in Mise Maker, inspect GameObject hierarchy paths and Unity-native `(X, Y, Z)` coordinates, and drop 3D Spatial Pins for your coding agent.
- **Track Designer (Custom Tab):** Reshape the circuit spline (`Assets/StreamingAssets/Tracks/coastal_circuit.track.json`), tune corner width/banking/boost pads, check live curvature & lap time estimates, and let Unity's `TrackSplineBuilder.cs` regenerate the drivable 3D road mesh & curbs.
- **Tuning (`ScriptableObject` ↔ JSON):** Edit `VehicleHandlingConfig.json` with smart sliders in Mise Maker while `MiseTuningSync.cs` mirrors values two-way with `Assets/Data/VehicleHandlingConfig.asset` without breaking `.meta` GUIDs.
- **Assets, Captures & Performance:** Review Kenney `.glb`/`.fbx`/`.ogg` assets (with `.meta` sidecars cleanly skipped), audition staging SFX candidates, inspect `\`/`F10` Unity playtest captures via `MiseBridge.cs`, and compare Unity frame-time regressions.
