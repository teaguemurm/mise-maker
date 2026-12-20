import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { disposeObject3D } from '../shared/threeDispose.ts';

export interface Model3DPreviewProps {
  url: string;
  ext?: string;
  label?: string;
  onStats?: (stats: { triangles: number; nodes: number }) => void;
}

function resolveModelExt(url: string, explicitExt?: string): string {
  if (explicitExt && explicitExt.trim()) {
    return explicitExt.trim().replace(/^\./, '').toLowerCase();
  }
  const cleanPath = url.split('?')[0].split('#')[0];
  const dot = cleanPath.lastIndexOf('.');
  return dot >= 0 ? cleanPath.slice(dot + 1).toLowerCase() : 'glb';
}

interface PreviewEngine {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  orbit: OrbitControls;
  grid: THREE.GridHelper;
  modelRoot: THREE.Group;
  ro: ResizeObserver;
  rafId: number;
}

export const Model3DPreview: React.FC<Model3DPreviewProps> = ({ url, ext, label, onStats }) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [turntable, setTurntable] = useState(true);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const engineRef = useRef<PreviewEngine | null>(null);
  const turntableRef = useRef(turntable);
  turntableRef.current = turntable;
  const wireframeRef = useRef(wireframe);
  wireframeRef.current = wireframe;
  const onStatsRef = useRef(onStats);
  onStatsRef.current = onStats;

  // Mount WebGLRenderer + OrbitControls once for component lifetime to avoid WebGL context churn
  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch (err) {
      setLoadState('error');
      setErrorMsg(err instanceof Error ? err.message : 'WebGL unavailable');
      return;
    }

    const w = Math.max(container.clientWidth, 320);
    const h = Math.max(container.clientHeight, 260);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#161514');

    const camera = new THREE.PerspectiveCamera(45, w / h, 0.05, 500);
    camera.position.set(2.4, 2.0, 2.8);

    const hemi = new THREE.HemisphereLight('#f4efe6', '#2a2724', 1.25);
    scene.add(hemi);
    const key = new THREE.DirectionalLight('#fff5e6', 1.45);
    key.position.set(4, 7, 5);
    scene.add(key);
    const rim = new THREE.DirectionalLight('#d6c6b2', 0.55);
    rim.position.set(-4, 3, -5);
    scene.add(rim);

    const grid = new THREE.GridHelper(6, 12, '#4a453f', '#272421');
    scene.add(grid);

    const modelRoot = new THREE.Group();
    scene.add(modelRoot);

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.08;

    const ro = new ResizeObserver(() => {
      const cw = Math.max(container.clientWidth, 240);
      const ch = Math.max(container.clientHeight, 200);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
      renderer.setSize(cw, ch, false);
    });
    ro.observe(container);

    const engine: PreviewEngine = {
      renderer,
      scene,
      camera,
      orbit,
      grid,
      modelRoot,
      ro,
      rafId: 0,
    };
    engineRef.current = engine;

    const animate = () => {
      engine.rafId = requestAnimationFrame(animate);
      if (turntableRef.current) {
        modelRoot.rotation.y += 0.006;
      }
      orbit.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelAnimationFrame(engine.rafId);
      ro.disconnect();
      orbit.dispose();
      disposeObject3D(modelRoot, { disposeSharedResources: true });
      disposeObject3D(grid, { disposeSharedResources: true });
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      engineRef.current = null;
    };
  }, []);

  // Load/swap model cleanly when url/ext changes, dynamically importing only the needed format loader
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const { modelRoot, camera, orbit } = engine;

    // Clear previous model & dispose its GPU resources (geometries, materials, textures)
    while (modelRoot.children.length > 0) {
      const child = modelRoot.children[0];
      modelRoot.remove(child);
      disposeObject3D(child, { disposeSharedResources: true });
    }
    modelRoot.rotation.set(0, 0, 0);

    let cancelled = false;
    setLoadState('loading');
    setErrorMsg('');

    const modelExt = resolveModelExt(url, ext);
    const loadObject = async (): Promise<THREE.Object3D> => {
      if (modelExt === 'fbx') {
        const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');
        const loader = new FBXLoader();
        return loader.loadAsync(url);
      }
      if (modelExt === 'obj') {
        const [{ OBJLoader }, { MTLLoader }] = await Promise.all([
          import('three/examples/jsm/loaders/OBJLoader.js'),
          import('three/examples/jsm/loaders/MTLLoader.js'),
        ]);
        const loader = new OBJLoader();
        const mtlUrl = url.replace(/\.obj(\?.*)?$/i, '.mtl$1');
        if (mtlUrl !== url) {
          try {
            const mtlResp = await fetch(mtlUrl);
            if (mtlResp.ok) {
              const mtlText = await mtlResp.text();
              const basePath = mtlUrl.slice(0, mtlUrl.lastIndexOf('/') + 1);
              const mtlLoader = new MTLLoader();
              mtlLoader.setResourcePath(basePath);
              const materials = mtlLoader.parse(mtlText, basePath);
              materials.preload();
              loader.setMaterials(materials);
            }
          } catch {
            // Optional sibling .mtl unavailable — fall back cleanly
          }
        }
        return loader.loadAsync(url);
      }
      const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(url);
      return gltf.scene;
    };

    void loadObject()
      .then((obj) => {
        if (cancelled) {
          disposeObject3D(obj, { disposeSharedResources: true });
          return;
        }
        let fallbackMat: THREE.MeshStandardMaterial | null = null;
        const getFallbackMat = () => {
          if (!fallbackMat) {
            fallbackMat = new THREE.MeshStandardMaterial({
              color: '#c8bfb2',
              roughness: 0.65,
              metalness: 0.15,
            });
          }
          return fallbackMat;
        };

        let triCount = 0;
        let nodeCount = 0;
        obj.traverse((child) => {
          nodeCount += 1;
          const m = child as THREE.Mesh;
          if (m.isMesh && m.geometry) {
            if (!m.geometry.getAttribute('normal')) {
              m.geometry.computeVertexNormals();
            }
            if (!m.material || (Array.isArray(m.material) && m.material.length === 0)) {
              m.material = getFallbackMat();
            }
            const mats = Array.isArray(m.material) ? m.material : [m.material];
            for (const mat of mats) {
              if (mat && 'wireframe' in mat) {
                (mat as THREE.MeshStandardMaterial).wireframe = wireframeRef.current;
              }
            }
            const idx = m.geometry.getIndex();
            const pos = m.geometry.getAttribute('position');
            if (idx) triCount += Math.floor(idx.count / 3);
            else if (pos) triCount += Math.floor(pos.count / 3);
          }
        });

        const rawBox = new THREE.Box3().setFromObject(obj);
        const rawSize = new THREE.Vector3();
        rawBox.getSize(rawSize);
        const rawMaxDim = Math.max(rawSize.x, rawSize.y, rawSize.z, 0.001);

        // Normalize oversized centimeter-scale FBX/OBJ exports cleanly onto the 6m turntable grid
        if (rawMaxDim > 6 || rawMaxDim < 0.05) {
          const normScale = 2.4 / rawMaxDim;
          obj.scale.multiplyScalar(normScale);
          obj.updateMatrixWorld(true);
        }

        const box = new THREE.Box3().setFromObject(obj);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        // Center XZ and rest bottom on Y = 0
        obj.position.set(-center.x, -box.min.y, -center.z);
        modelRoot.add(obj);
        onStatsRef.current?.({ triangles: triCount, nodes: nodeCount });

        const maxDim = Math.max(size.x, size.y, size.z, 0.5);
        const dist = maxDim * 1.9;
        camera.position.set(dist * 0.85, dist * 0.72, dist * 0.95);
        orbit.target.set(0, size.y * 0.45, 0);
        orbit.update();
        setLoadState('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadState('error');
        const rawMsg = err instanceof Error ? err.message : 'Failed to load 3D model';
        if (/outside the bounds of the DataView/i.test(rawMsg)) {
          setErrorMsg(`file appears truncated or invalid .${modelExt} data`);
        } else if (modelExt === 'fbx' && /reading 'a'|Cannot read properties of undefined|FBX/i.test(rawMsg)) {
          setErrorMsg(
            'ASCII or legacy FBX variant is not supported by WebGL FBXLoader — export .glb or binary FBX 7.4+ for live 3D preview'
          );
        } else {
          setErrorMsg(rawMsg);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [url, ext]);

  useEffect(() => {
    const root = engineRef.current?.modelRoot;
    if (!root) return;
    root.traverse((child) => {
      const m = child as THREE.Mesh;
      if (!m.isMesh) return;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (mat && 'wireframe' in mat) {
          (mat as THREE.MeshStandardMaterial).wireframe = wireframe;
        }
      }
    });
  }, [wireframe]);

  return (
    <div style={{ position: 'relative', width: '100%', height: '100%', minHeight: 320 }}>
      <div
        ref={mountRef}
        data-testid="asset-model3d-preview"
        style={{ width: '100%', height: '100%', minHeight: 320, borderRadius: 6, overflow: 'hidden' }}
      />
      <div
        style={{
          position: 'absolute',
          top: 10,
          left: 10,
          display: 'flex',
          alignItems: 'center',
          gap: 6,
          background: 'rgba(20, 19, 17, 0.82)',
          border: '1px solid var(--border-subtle)',
          borderRadius: 6,
          padding: '4px 8px',
          backdropFilter: 'blur(6px)',
        }}
      >
        <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-terminal, #f4efe6)' }}>
          {label || '3D Model'} · Drag orbit · Scroll zoom
        </span>
        <button
          type="button"
          className={turntable ? 'active' : ''}
          onClick={() => setTurntable((t) => !t)}
          style={{ padding: '2px 7px', fontSize: 11 }}
        >
          Turntable
        </button>
        <button
          type="button"
          className={wireframe ? 'active' : ''}
          onClick={() => setWireframe((w) => !w)}
          style={{ padding: '2px 7px', fontSize: 11 }}
        >
          Wireframe
        </button>
      </div>
      {loadState === 'loading' && (
        <div
          className="mono"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
            fontSize: 12,
            color: 'var(--text-muted)',
          }}
        >
          Loading 3D mesh…
        </div>
      )}
      {loadState === 'error' && (
        <div
          className="mono"
          style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 18,
            textAlign: 'center',
            fontSize: 12,
            color: 'var(--status-redo)',
          }}
        >
          Failed to render 3D model: {errorMsg}
        </div>
      )}
    </div>
  );
};
