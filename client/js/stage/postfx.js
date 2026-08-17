// Post-processing — HIGH tier only. Every material is designed to look correct
// with bloom OFF (design rule), so MED/LOW simply render straight to the canvas
// and lose nothing but the halo and the film grade.
//
// Chain:  Render -> Bloom -> OutputPass (ACES + sRGB) -> Grade (CA + grain)
//
// The grade pass sits AFTER OutputPass on purpose: chromatic aberration and
// grain are display-space artefacts of a lens and a sensor, not of the light in
// the room. Doing them in linear HDR makes grain explode in the shadows.
//
// Bloom is tuned for "luminous, still readable": a threshold above the body of
// the holo surfaces so only rims, cores and emissive hot-spots bloom, a modest
// strength, and a mid radius. Text sprites and hairline edges stay crisp.

import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { Quality } from "../core/quality.js";
import { renderer, scene, camera, setPostFx } from "./stage.js";

/* ---------- film grade: subtle lens + sensor, 4 texture taps ---------- */
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAmount: { value: 1 },          // global dial, 0 disables the look
    uAberration: { value: 0.0022 }, // px offset at the extreme corner
    uGrain: { value: 0.020 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uAmount;
    uniform float uAberration;
    uniform float uGrain;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec2 d = vUv - 0.5;
      float r2 = dot(d, d);

      // Aberration scales with r^2, so the centre of frame (where the subject
      // and all the type live) is mathematically untouched.
      float amt = uAberration * r2 * uAmount;
      vec4 c = texture2D(tDiffuse, vUv);
      c.r = texture2D(tDiffuse, vUv - d * amt).r;
      c.b = texture2D(tDiffuse, vUv + d * amt).b;

      // Grain, rolled off in the highlights so glows stay clean.
      float luma = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      float n = hash(vUv * 1024.0 + fract(uTime) * 91.7) - 0.5;
      c.rgb += n * uGrain * uAmount * (1.0 - luma * 0.75);

      gl_FragColor = c;
    }
  `,
};

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));

// (resolution, strength, radius, threshold)
// The reference is a phone camera pointed at a monitor: EVERY lit thing bleeds
// into what is next to it, and that optical bloom is a large part of why it
// reads as beautiful rather than as geometry. At threshold 0.85 almost nothing
// qualified, so the render stayed razor-sharp and looked like clean CGI. The
// threshold now sits below the body of the image and the strength is roughly
// tripled, so light spills the way it does through a lens.
// The reference is CRISP. Its orbital lines have hard, readable edges and only
// the nucleus and the hottest parts of the lines actually bleed. Cranking bloom
// to make everything glow turned the whole object to mush — the opposite error
// from leaving the threshold so high that nothing bloomed at all.
const bloom = new UnrealBloomPass(
  new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.48, 0.66, 0.72
);
composer.addPass(bloom);
composer.addPass(new OutputPass());

const grade = new ShaderPass(GradeShader);
composer.addPass(grade);

setPostFx({
  enabled: () => Quality.params.bloom,
  render: (dt) => {
    // Wrapped so the grain hash never loses float precision in a long session.
    grade.uniforms.uTime.value = (grade.uniforms.uTime.value + (dt || 0.016)) % 60;
    composer.render();
  },
  resize: (w, h, dpr) => {
    composer.setPixelRatio(dpr);
    composer.setSize(w, h);
    bloom.resolution.set(w / 2, h / 2); // half-res halo: cheap, and softer
  },
});
