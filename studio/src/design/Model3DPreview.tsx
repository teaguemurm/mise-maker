import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export interface Model3DPreviewProps {
  url: string;
  label?: string;
  onStats?: (stats: { triangles: number; nodes: number }) => void;
}

export const Model3DPreview: React.FC<Model3DPreviewProps> = ({ url, label, onStats }) => {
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
    renderer.setSize(w, h);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#10141c');

    const camera = new THREE.PerspectiveCamera(45, w / h, 0.05, 200);
    camera.position.set(2.4, 2.0, 2.8);

    const hemi = new THREE.HemisphereLight('#dce8ff', '#2a303c', 1.2);
    scene.add(hemi);
    const key = new THREE.DirectionalLight('#fff5e6', 1.4);
    key.position.set(4, 7, 5);
    scene.add(key);
    const rim = new THREE.DirectionalLight('#6cb6ff', 0.55);
    rim.position.set(-4, 3, -5);
    scene.add(rim);

    const grid = new THREE.GridHelper(6, 12, '#3b4559', '#1e2430');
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

    const loader = new GLTFLoader();
    void loader
      .loadAsync(url)
      .then((gltf) => {
        if (cancelled) return;
        const obj = gltf.scene;
        const box = new THREE.Box3().setFromObject(obj);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);

        // Center XZ and rest bottom on Y = 0
        obj.position.set(-center.x, -box.min.y, -center.z);
        modelRoot.add(obj);

        let triCount = 0;
        let nodeCount = 0;
        obj.traverse((child) => {
          nodeCount += 1;
          const m = child as THREE.Mesh;
          if (m.isMesh && m.geometry) {
            const idx = m.geometry.getIndex();
            const pos = m.geometry.getAttribute('position');
            if (idx) triCount += Math.floor(idx.count / 3);
            else if (pos) triCount += Math.floor(pos.count / 3);
          }
        });
        onStats?.({ triangles: triCount, nodes: nodeCount });

        const maxDim = Math.max(size.x, size.y, size.z, 0.5);
        const dist = maxDim * 2.1;
        camera.position.set(dist * 0.85, dist * 0.72, dist * 0.95);
        orbit.target.set(0, size.y * 0.45, 0);
        orbit.update();
        setLoadState('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadState('error');
        setErrorMsg(err instanceof Error ? err.message : 'Failed to load 3D model');
      });

    const ro = new ResizeObserver(() => {
      const cw = Math.max(container.clientWidth, 240);
      const ch = Math.max(container.clientHeight, 200);
      camera.aspect = cw / ch;
      camera.updateProjectionMatrix();
      renderer.setSize(cw, ch);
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
  }, [url]);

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
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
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
          height: 340,
          borderRadius: 8,
          overflow: 'hidden',
          border: '1px solid var(--border-subtle)',
          background: '#10141c',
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
              background: '#10141c',
            }}
          >
            3D preview unavailable ({errorMsg})
          </div>
        )}
      </div>
    </div>
  );
};
