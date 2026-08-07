// Post-processing — half-res UnrealBloom at HIGH tier only. Every material is
// designed to look correct with bloom OFF (design rule), so MED/LOW just skip it.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { Quality } from "../core/quality.js";
import { renderer, scene, camera, setPostFx } from "./stage.js";

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(
  new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.32, 0.35, 0.85
);
composer.addPass(bloom);
composer.addPass(new OutputPass());

setPostFx({
  enabled: () => Quality.params.bloom,
  render: () => composer.render(),
  resize: (w, h, dpr) => {
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    bloom.resolution.set(w / 2, h / 2);
  },
});
