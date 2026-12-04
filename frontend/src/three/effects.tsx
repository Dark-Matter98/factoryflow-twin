/** Screen-space finishing for the 3D view, using the passes that ship with three.js (no extra package):
 * 4x multisampled render, ambient occlusion (the soft dark where things meet the floor and each other),
 * a little bloom on lamps and windows, then tone mapping. */
import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { GTAOPass } from "three/examples/jsm/postprocessing/GTAOPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

export const LABEL_LAYER = 1;

type Hidden = { _overrideVisibility: () => void; _visibilityCache: THREE.Object3D[]; scene: THREE.Scene };

/** Ambient occlusion that ignores labels, light halos, glass and wire mesh: they should not darken what is behind them. */
class SolidAOPass extends GTAOPass {
  constructor(scene: THREE.Scene, camera: THREE.Camera) {
    super(scene, camera);
    const self = this as unknown as Hidden;
    self._overrideVisibility = () => {
      self.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | undefined;
        const skip = (o as THREE.Sprite).isSprite || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (m && !Array.isArray(m) && m.transparent);
        if (skip && o.visible) { o.visible = false; self._visibilityCache.push(o); }
      });
    };
  }
}

export function Effects({ labels = true }: { labels?: boolean }) {
  const { gl, scene, camera, size, viewport } = useThree();
  const composer = useMemo(() => {
    const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    const c = new EffectComposer(gl, target);
    c.addPass(new RenderPass(scene, camera));
    const ao = new SolidAOPass(scene, camera);
    ao.blendIntensity = 1.15;
    ao.updateGtaoMaterial({ radius: 0.55, distanceExponent: 1.4, thickness: 1.2, scale: 1.25, samples: 16, screenSpaceRadius: false });
    ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    c.addPass(ao);
    c.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.22, 0.4, 1.3));
    c.addPass(new OutputPass());
    return c;
  }, [gl, scene, camera]);
  useEffect(() => { composer.setPixelRatio(viewport.dpr); composer.setSize(size.width, size.height); }, [composer, size, viewport.dpr]);
  useEffect(() => () => composer.dispose(), [composer]);
  useFrame(() => {
    // Labels are on layer 1 and are drawn last, straight to the screen, so occlusion and bloom never touch them.
    camera.layers.set(0);
    composer.render();
    if (!labels) return;
    const auto = gl.autoClear, bg = scene.background, fog = scene.fog;
    gl.autoClear = false;
    scene.background = null; // a colour background would repaint the whole picture
    scene.fog = null;
    camera.layers.set(LABEL_LAYER);
    gl.render(scene, camera);
    camera.layers.set(0);
    scene.background = bg; scene.fog = fog;
    gl.autoClear = auto;
  }, 1);
  return null;
}
