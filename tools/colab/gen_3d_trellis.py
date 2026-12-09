"""Remote Colab script: Image-to-3D (TRELLIS.2 / TRELLIS) + retro low-poly decimation & pixelization."""

from __future__ import annotations

import io
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

JOB_PATH = Path("/content/job_3d.json")


def run(cmd: list[str], *, cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    print(f"+ {' '.join(cmd)}", flush=True)
    merged = os.environ.copy()
    if env:
        merged.update(env)
    proc = subprocess.run(cmd, cwd=str(cwd) if cwd else None, env=merged, text=True, capture_output=True)
    if proc.stdout:
        print(proc.stdout[-4000:], flush=True)
    if proc.returncode != 0:
        if proc.stderr:
            print(proc.stderr[-4000:], file=sys.stderr, flush=True)
        raise subprocess.CalledProcessError(proc.returncode, cmd, output=proc.stdout, stderr=proc.stderr)


def ensure_postproc_deps() -> None:
    try:
        import fast_simplification  # noqa: F401
        import pygltflib  # noqa: F401
        import trimesh  # noqa: F401
    except ImportError:
        run(
            [
                sys.executable,
                "-m",
                "pip",
                "install",
                "-q",
                "trimesh",
                "fast-simplification",
                "pygltflib",
                "pillow",
                "rembg",
                "onnxruntime",
            ]
        )


def pixelize_pil_image(img, size: int, colors: int, palette_path: Path | None):
    from PIL import Image

    rgba = img.convert("RGBA").resize((size, size), Image.Resampling.NEAREST)
    rgb = rgba.convert("RGB")
    if palette_path and palette_path.is_file():
        pal_src = Image.open(palette_path).convert("RGB").quantize(colors=min(256, colors), dither=Image.Dither.NONE)
        quant = rgb.quantize(palette=pal_src, dither=Image.Dither.NONE).convert("RGB")
    else:
        quant = rgb.quantize(colors=colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert("RGB")
    return quant


def postprocess_to_retro_glb(
    raw_glb: Path,
    out_glb: Path,
    *,
    target_faces: int,
    height_meters: float,
    tex_size: int,
    colors: int,
    palette_path: Path | None,
) -> dict:
    """Decimate mesh, normalize Godot scale (base y=0), pixelize embedded albedo, and set NEAREST samplers."""
    import numpy as np
    import pygltflib
    import trimesh
    from PIL import Image

    scene_or_mesh = trimesh.load(str(raw_glb), force="mesh")
    if isinstance(scene_or_mesh, trimesh.Scene):
        mesh = trimesh.util.concatenate(tuple(scene_or_mesh.geometry.values()))
    else:
        mesh = scene_or_mesh

    orig_faces = int(len(mesh.faces))
    print(f"[3d] Loaded raw mesh: {len(mesh.vertices)} verts, {orig_faces} faces", flush=True)

    # Normalize scale so model height == height_meters, centered on XZ with base resting at y = 0
    bounds = mesh.bounds
    extents = bounds[1] - bounds[0]
    current_h = float(extents[1]) if extents[1] > 1e-6 else float(np.max(extents))
    scale = height_meters / max(current_h, 1e-6)
    mesh.apply_scale(scale)
    bounds = mesh.bounds
    center_x = 0.5 * (bounds[0][0] + bounds[1][0])
    center_z = 0.5 * (bounds[0][2] + bounds[1][2])
    min_y = bounds[0][1]
    mesh.apply_translation([-center_x, -min_y, -center_z])

    # Quadratic edge-collapse decimation
    if orig_faces > target_faces:
        try:
            mesh = mesh.simplify_quadric_decimation(face_count=target_faces)
        except TypeError:
            # Older trimesh signature takes target face count positionally
            mesh = mesh.simplify_quadric_decimation(target_faces)
        print(f"[3d] Decimated mesh: {len(mesh.vertices)} verts, {len(mesh.faces)} faces", flush=True)

    # Pixelize texture on visual material if present, or bake vertex colors into a pixelized UV texture
    vis = getattr(mesh, "visual", None)
    mat = getattr(vis, "material", None)
    has_tex = mat is not None and (getattr(mat, "baseColorTexture", None) is not None or getattr(mat, "image", None) is not None)
    if has_tex:
        base_img = getattr(mat, "baseColorTexture", None) or getattr(mat, "image", None)
        pix = pixelize_pil_image(base_img, tex_size, colors, palette_path)
        if hasattr(mat, "baseColorTexture"):
            mat.baseColorTexture = pix
        if hasattr(mat, "image"):
            mat.image = pix
        if hasattr(mat, "roughnessFactor"):
            mat.roughnessFactor = 0.92
        if hasattr(mat, "metallicFactor"):
            mat.metallicFactor = 0.0
    elif vis is not None and hasattr(vis, "vertex_colors") and len(getattr(vis, "vertex_colors", [])) == len(mesh.vertices):
        # Quantize vertex colors to retro palette and bake onto a simple UV atlas via xatlas if available
        vcols = np.asarray(vis.vertex_colors)[:, :3].astype(np.uint8)
        strip = Image.fromarray(vcols.reshape(1, -1, 3), mode="RGB")
        if palette_path and palette_path.is_file():
            pal_src = Image.open(palette_path).convert("RGB").quantize(colors=min(256, colors), dither=Image.Dither.NONE)
            q_strip = strip.quantize(palette=pal_src, dither=Image.Dither.NONE).convert("RGB")
        else:
            q_strip = strip.quantize(colors=colors, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE).convert("RGB")
        q_rgb = np.asarray(q_strip).reshape(-1, 3)
        q_rgba = np.concatenate([q_rgb, np.full((len(q_rgb), 1), 255, dtype=np.uint8)], axis=1)
        mesh.visual.vertex_colors = q_rgba
        try:
            import xatlas
            from trimesh.visual.material import PBRMaterial
            from trimesh.visual.texture import TextureVisuals

            vmapping, indices, uvs = xatlas.parametrize(mesh.vertices.astype(np.float32), mesh.faces.astype(np.uint32))
            new_verts = mesh.vertices[vmapping]
            new_cols = q_rgb[vmapping]
            tex = np.zeros((tex_size, tex_size, 3), dtype=np.uint8)
            filled = np.zeros((tex_size, tex_size), dtype=bool)
            # Rasterize each triangle's average color onto its UV bounding box for crisp low-poly atlas texels
            for f in indices:
                pts = uvs[f]
                px = np.clip((pts[:, 0] * (tex_size - 1)).astype(int), 0, tex_size - 1)
                py = np.clip(((1.0 - pts[:, 1]) * (tex_size - 1)).astype(int), 0, tex_size - 1)
                tri_col = np.mean(new_cols[f], axis=0).astype(np.uint8)
                x0, x1 = max(0, int(px.min()) - 1), min(tex_size - 1, int(px.max()) + 1)
                y0, y1 = max(0, int(py.min()) - 1), min(tex_size - 1, int(py.max()) + 1)
                tex[y0 : y1 + 1, x0 : x1 + 1] = tri_col
                filled[y0 : y1 + 1, x0 : x1 + 1] = True
            if not filled.all() and filled.any():
                tex[~filled] = np.median(new_cols, axis=0).astype(np.uint8)
            tex_img = pixelize_pil_image(Image.fromarray(tex, mode="RGB"), tex_size, colors, palette_path)
            pbr = PBRMaterial(baseColorTexture=tex_img, roughnessFactor=0.92, metallicFactor=0.0)
            mesh = trimesh.Trimesh(vertices=new_verts, faces=indices, visual=TextureVisuals(uv=uvs, material=pbr), process=False)
            print(f"[3d] Baked quantized vertex colors -> {tex_size}x{tex_size} UV texture atlas", flush=True)
        except Exception as exc:
            print(f"[3d] Keeping quantized vertex colors (atlas bake skipped: {exc})", flush=True)

    out_glb.parent.mkdir(parents=True, exist_ok=True)
    mesh.export(str(out_glb))

    # Patch embedded images (if any weren't touched by trimesh) and enforce NEAREST samplers in GLB
    gltf = pygltflib.GLTF2().load(str(out_glb))
    if not gltf.samplers:
        gltf.samplers = [pygltflib.Sampler(magFilter=9728, minFilter=9728, wrapS=10497, wrapT=10497)]
    else:
        for s in gltf.samplers:
            s.magFilter = 9728  # NEAREST
            s.minFilter = 9728  # NEAREST
    for tex in gltf.textures or []:
        tex.sampler = 0
    gltf.save(str(out_glb))

    return {
        "orig_faces": orig_faces,
        "final_faces": int(len(mesh.faces)),
        "final_verts": int(len(mesh.vertices)),
        "height_meters": height_meters,
        "tex_size": tex_size,
    }


def run_trellis2(cfg: dict, raw_glb: Path) -> None:
    repo_dir = Path("/content/TRELLIS.2")
    if not repo_dir.is_dir():
        run(["git", "clone", "--depth", "1", "https://github.com/microsoft/TRELLIS.2.git", str(repo_dir)])
        setup_sh = repo_dir / "setup.sh"
        if setup_sh.is_file():
            run(["bash", "setup.sh", "--basic", "--flash-attn", "--nvdiffrast", "--nvdiffrec", "--cumesh", "--o-voxel", "--flexgemm"], cwd=repo_dir)
        elif (repo_dir / "requirements.txt").is_file():
            run([sys.executable, "-m", "pip", "install", "-q", "-r", "requirements.txt"], cwd=repo_dir)

    sys.path.insert(0, str(repo_dir))
    os.environ["OPENCV_IO_ENABLE_OPENEXR"] = "1"
    os.environ["PYTORCH_CUDA_ALLOC_CONF"] = "expandable_segments:True"

    import o_voxel
    from PIL import Image
    from trellis2.pipelines import Trellis2ImageTo3DPipeline

    pipeline = Trellis2ImageTo3DPipeline.from_pretrained(cfg["model_repo"])
    pipeline.cuda()

    image = Image.open(cfg["input_image_remote"]).convert("RGBA")
    mesh = pipeline.run(image, seed=int(cfg["seed"]))[0]
    mesh.simplify(max(16000, int(cfg["target_faces"]) * 8))

    glb = o_voxel.postprocess.to_glb(
        vertices=mesh.vertices,
        faces=mesh.faces,
        attr_volume=mesh.attrs,
        coords=mesh.coords,
        attr_layout=mesh.layout,
        voxel_size=mesh.voxel_size,
        aabb=[[-0.5, -0.5, -0.5], [0.5, 0.5, 0.5]],
        decimation_target=max(10000, int(cfg["target_faces"]) * 4),
        texture_size=1024,
        remesh=bool(cfg.get("remesh", False)),
        remesh_band=1,
        remesh_project=0,
        verbose=True,
    )
    raw_glb.parent.mkdir(parents=True, exist_ok=True)
    glb.export(str(raw_glb), extension_webp=False)


def run_trellis1(cfg: dict, raw_glb: Path) -> None:
    repo_dir = Path("/content/TRELLIS")
    if not repo_dir.is_dir():
        run(["git", "clone", "--depth", "1", "--recurse-submodules", "https://github.com/microsoft/TRELLIS.git", str(repo_dir)])
        if (repo_dir / "setup.sh").is_file():
            run(["bash", "setup.sh", "--basic", "--xformers", "--flash-attn", "--diffoctreerast", "--spconv", "--mipgaussian", "--kaolin", "--nvdiffrast"], cwd=repo_dir)

    sys.path.insert(0, str(repo_dir))
    os.environ["SPCONV_ALGO"] = "native"
    from PIL import Image
    from trellis.pipelines import TrellisImageTo3DPipeline
    from trellis.utils import postprocessing_utils

    pipeline = TrellisImageTo3DPipeline.from_pretrained(cfg["model_repo"])
    pipeline.cuda()

    image = Image.open(cfg["input_image_remote"]).convert("RGBA")
    outputs = pipeline.run(image, seed=int(cfg["seed"]))
    glb = postprocessing_utils.to_glb(
        outputs["gaussian"][0],
        outputs["mesh"][0],
        simplify=0.95,
        texture_size=1024,
    )
    raw_glb.parent.mkdir(parents=True, exist_ok=True)
    glb.export(str(raw_glb))


def run_triposr(cfg: dict, raw_glb: Path) -> None:
    """Fast MIT-licensed T4-friendly Image-to-3D backend (stabilityai/TripoSR) with pure-Python marching cubes."""
    repo_dir = Path("/content/TripoSR")
    if not repo_dir.is_dir():
        run(["git", "clone", "--depth", "1", "https://github.com/VAST-AI-Research/TripoSR.git", str(repo_dir)])
        run(
            [
                sys.executable,
                "-m",
                "pip",
                "install",
                "-q",
                "omegaconf",
                "einops",
                "transformers==4.46.2",
                "huggingface-hub",
                "trimesh",
                "rembg",
                "onnxruntime",
                "imageio",
                "xatlas",
                "moderngl",
                "scikit-image",
            ]
        )

    # Pure-Python shim for torchmcubes using scikit-image (avoids C++ build failures on Python 3.13 / modern PyTorch)
    shim_path = repo_dir / "torchmcubes.py"
    shim_path.write_text(
        "import numpy as np\n"
        "import torch\n"
        "from skimage.measure import marching_cubes as _mc\n\n"
        "def marching_cubes(volume, level=0.0):\n"
        "    vol = volume.detach().cpu().numpy().astype(np.float32)\n"
        "    verts, faces, _, _ = _mc(vol, level=float(level))\n"
        "    return torch.from_numpy(verts.copy()).float(), torch.from_numpy(faces.copy()).long()\n",
        encoding="utf-8",
    )

    out_dir = Path("/content/triposr_out")
    out_dir.mkdir(parents=True, exist_ok=True)
    run(
        [
            sys.executable,
            "run.py",
            cfg["input_image_remote"],
            "--output-dir",
            str(out_dir),
            "--model-save-format",
            "glb",
        ],
        cwd=repo_dir,
        env={"PYTHONPATH": str(repo_dir)},
    )
    generated = list(out_dir.rglob("*.glb")) or list(out_dir.rglob("*.obj"))
    if not generated:
        raise RuntimeError(f"TripoSR finished without producing a mesh in {out_dir}")
    src_mesh = generated[0]
    raw_glb.parent.mkdir(parents=True, exist_ok=True)
    if src_mesh.suffix.lower() == ".glb":
        shutil.copy2(src_mesh, raw_glb)
    else:
        import trimesh

        loaded = trimesh.load(str(src_mesh))
        loaded.export(str(raw_glb))


def main() -> None:
    cfg = json.loads(JOB_PATH.read_text(encoding="utf-8"))
    os.environ["HF_HOME"] = cfg["hf_cache_dir"]
    Path(cfg["hf_cache_dir"]).mkdir(parents=True, exist_ok=True)
    if cfg.get("raw_drive_dir"):
        Path(cfg["raw_drive_dir"]).mkdir(parents=True, exist_ok=True)
    if cfg.get("lowpoly_drive_dir"):
        Path(cfg["lowpoly_drive_dir"]).mkdir(parents=True, exist_ok=True)

    import torch

    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "CPU"
    print(f"[3d] Running {cfg['backend']} ({cfg['model_repo']}) on {gpu}", flush=True)

    ensure_postproc_deps()

    raw_glb = Path(cfg.get("raw_output_remote") or f"/content/{cfg['name']}_raw.glb")
    if cfg["backend"] == "trellis2":
        run_trellis2(cfg, raw_glb)
    elif cfg["backend"] == "trellis1":
        run_trellis1(cfg, raw_glb)
    else:
        run_triposr(cfg, raw_glb)

    # Archive high-poly raw GLB and source concept image to Drive when mounted
    if cfg.get("raw_drive_dir"):
        shutil.copy2(raw_glb, Path(cfg["raw_drive_dir"]) / f"{cfg['name']}_raw.glb")
        shutil.copy2(cfg["input_image_remote"], Path(cfg["raw_drive_dir"]) / f"{cfg['name']}_concept.png")

    out_glb = Path(cfg["local_output_remote"])
    palette_path = Path(cfg["palette_remote"]) if cfg.get("palette_remote") else None
    stats = postprocess_to_retro_glb(
        raw_glb,
        out_glb,
        target_faces=int(cfg["target_faces"]),
        height_meters=float(cfg["height_meters"]),
        tex_size=int(cfg["tex_size"]),
        colors=int(cfg["colors"]),
        palette_path=palette_path,
    )

    meta = {**cfg, "gpu": gpu, **stats}
    if cfg.get("lowpoly_drive_dir"):
        drive_lowpoly = Path(cfg["lowpoly_drive_dir"]) / f"{cfg['name']}.glb"
        shutil.copy2(out_glb, drive_lowpoly)
        print(f"[3d] Archived low-poly ({stats['final_faces']} faces) -> {drive_lowpoly}", flush=True)
    if cfg.get("raw_drive_dir"):
        (Path(cfg["raw_drive_dir"]) / f"{cfg['name']}_meta.json").write_text(json.dumps(meta, indent=2) + "\n")
        print(f"[3d] Archived raw -> {cfg['raw_drive_dir']}", flush=True)
    print(f"[3d] Complete: {stats}", flush=True)


if __name__ == "__main__":
    main()
