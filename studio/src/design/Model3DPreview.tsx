import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';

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

export const Model3DPreview: React.FC<Model3DPreviewProps> = ({ url, ext, label, onStats }) => {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [wireframe, setWireframe] = useState(false);
  const [turntable, setTurntable] = useState(true);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [errorMsg, setErrorMsg] = useState('');
  const modelRootRef = useRef<THREE.Group | null>(null);
  const turntableRef = useRef(turntable);
  turntableRef.current = turntable;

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
    modelRootRef.current = modelRoot;

    const orbit = new OrbitControls(camera, renderer.domElement);
    orbit.enableDamping = true;
    orbit.dampingFactor = 0.08;

    let cancelled = false;
    setLoadState('loading');
    setErrorMsg('');

    const modelExt = resolveModelExt(url, ext);
    const loadObject = async (): Promise<THREE.Object3D> => {
      if (modelExt === 'fbx') {
        const loader = new FBXLoader();
        return loader.loadAsync(url);
      }
      if (modelExt === 'obj') {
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
      const loader = new GLTFLoader();
      const gltf = await loader.loadAsync(url);
      return gltf.scene;
    };

    void loadObject()
      .then((obj) => {
        if (cancelled) return;
        const fallbackMat = new THREE.MeshStandardMaterial({
          color: '#c8bfb2',
          roughness: 0.65,
          metalness: 0.15,
        });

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
              m.material = fallbackMat;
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
        onStats?.({ triangles: triCount, nodes: nodeCount });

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
          setErrorMsg('ASCII or legacy FBX variant is not supported by WebGL FBXLoader — export .glb or binary FBX 7.4+ for live 3D preview');
        } else {
          setErrorMsg(rawMsg);
        }
      });

    const ro = new ResizeObserver(() => {
      const cw = Math.max(container.clientWidth, 240);
      const ch = Math.max(container.clientHeight, 200);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
      renderer.setSize(cw, ch, false);
    });
    ro.observe(container);

    let rafId = 0;
    const animate = () => {
      rafId = requestAnimationFrame(animate);
      if (turntableRef.current && modelRootRef.current) {
        modelRootRef.current.rotation.y += 0.006;
      }
      orbit.update();
      renderer.render(scene, camera);
    };
    animate();

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
      orbit.dispose();
      modelRoot.traverse((child) => {
        const m = child as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mat = m.material;
        if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose());
        else if (mat) mat.dispose();
      });
      renderer.dispose();
      modelRootRef.current = null;
    };
  }, [url, ext]);

  useEffect(() => {
    const root = modelRootRef.current;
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
  }, [wireframe, loadState]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minHeight: 0, height: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
        <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
          {label || '3D Model Preview'} · LMB Orbit · Wheel Zoom
        </span>
        <div style={{ display: 'flex', gap: 5 }}>
          <button
            type="button"
            className={turntable ? 'active' : 'ghost'}
            onClick={() => setTurntable((v) => !v)}
            style={{ fontSize: 11, padding: '2px 7px' }}
          >
            Turntable
          </button>
          <button
            type="button"
            className={wireframe ? 'active' : 'ghost'}
            onClick={() => setWireframe((v) => !v)}
            style={{ fontSize: 11, padding: '2px 7px' }}
          >
            Wireframe
          </button>
        </div>
      </div>

      <div
        data-testid="asset-model3d-preview"
        style={{
          position: 'relative',
          width: '100%',
          flex: 1,
          minHeight: 320,
          borderRadius: 8,
          overflow: 'hidden',
          border: '1px solid var(--border-subtle)',
          background: '#161514',
        }}
      >
        <div ref={mountRef} style={{ width: '100%', height: '100%' }} />
        {loadState === 'loading' && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 12,
              color: 'var(--text-muted)',
              pointerEvents: 'none',
            }}
          >
            Loading 3D model…
          </div>
        )}
        {loadState === 'error' && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 16,
              textAlign: 'center',
              fontSize: 12,
              color: 'var(--text-secondary)',
              background: '#161514',
            }}
          >
            3D preview unavailable ({errorMsg})
          </div>
        )}
      </div>
    </div>
  );
};
