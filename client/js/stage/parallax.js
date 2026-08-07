// Head-tracked parallax — one signal drives both worlds: the WebGL camera
// dollies, and the DOM panel planes shift via CSS vars (Z2 x0.5, Z3 x1.0).
// Falls back to subtle mouse parallax when face tracking is off.
import { JBus } from "../core/bus.js";
import { Spring } from "../core/spring.js";
import { camera, cameraBase, onFrame } from "./stage.js";

const sx = new Spring(0, 60, 14);
const sy = new Spring(0, 60, 14);
let faceFresh = 0;

JBus.on("face.pose", (d) => {
  // d.x/d.y normalized -1..1 (from gestures/head.js)
  sx.target = Math.max(-1, Math.min(1, d.x || 0));
  sy.target = Math.max(-1, Math.min(1, d.y || 0));
  faceFresh = performance.now();
});

addEventListener("mousemove", (e) => {
  if (performance.now() - faceFresh < 1500) return; // face wins
  sx.target = (e.clientX / innerWidth - 0.5) * 0.5;
  sy.target = (e.clientY / innerHeight - 0.5) * 0.5;
});

const root = document.documentElement;
onFrame((dt) => {
  sx.update(dt);
  sy.update(dt);
  camera.position.x = cameraBase.x + sx.value * 0.42;
  camera.position.y = cameraBase.y - sy.value * 0.3;
  root.style.setProperty("--parallax-x", `${(-sx.value * 8).toFixed(2)}px`);
  root.style.setProperty("--parallax-y", `${(-sy.value * 6).toFixed(2)}px`);
});
