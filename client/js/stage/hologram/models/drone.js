// Drone — FPV-class quadcopter ("Jarvis, show me how a drone works").
// X-frame with four motor pods, counter-rotating props spinning at speed, a
// full flight-controller stack between the plates, 2-axis stabilized camera
// gimbal, GPS mast, and a schematic layer with prop-disc datums and CW/CCW tags.
import * as THREE from "three";
import { part, textSprite, schematicFrame, schematicRing, dimensionLine } from "../holo-material.js";
import { registerModel } from "../registry.js";

registerModel("drone", "Quadcopter Drone", () => {
  const g = new THREE.Group();

  // +Z is forward. Diagonal motors spin the same way; adjacent ones oppose,
  // so the four torques cancel and yaw is commanded by throttle differences.
  const ARMS = [
    { sx: 1, sz: 1, label: "Front-Right" },
    { sx: -1, sz: 1, label: "Front-Left" },
    { sx: -1, sz: -1, label: "Rear-Left" },
    { sx: 1, sz: -1, label: "Rear-Right" },
  ];
  const MR = 0.85; // motor offset on each axis

  /* ---------------- frame ---------------- */
  g.add(part(new THREE.BoxGeometry(0.64, 0.028, 0.5), {
    id: "plate_bottom", name: "Bottom Frame Plate", color: 0x1fa8c9,
    blurb: "Carbon base plate. The arms bolt through it, and it takes the landing loads so the electronics above never do.",
    pos: [0, 0, 0], dir: [0, -0.5, -1],
  }));
  g.add(part(new THREE.BoxGeometry(0.6, 0.028, 0.46), {
    id: "plate_top", name: "Top Frame Plate", color: 0x1fa8c9,
    blurb: "Closes the electronics bay into a rigid box section. Rigidity matters: frame flex shows up as noise in the gyro data.",
    pos: [0, 0.26, 0], dir: [0, 1, 0],
  }));

  const props = [];
  let plateMat = null;
  for (const { sx, sz, label } of ARMS) {
    const yaw = Math.atan2(-sz, sx); // long axis of the arm points at the motor
    const spin = sx * sz > 0 ? 1 : -1; // +1 = CCW seen from above

    // arm
    const arm = part(new THREE.BoxGeometry(1.03, 0.05, 0.1), {
      id: `arm_${label.toLowerCase()}`, name: `${label} Arm`, color: 0x1fa8c9,
      blurb: "Carbon boom carrying motor current out and thrust loads back. Stiffness here sets how cleanly the craft responds.",
      pos: [0.485 * sx, 0.02, 0.485 * sz], rot: [0, yaw, 0], dir: [sx, 0, sz],
    });
    g.add(arm);
    plateMat = plateMat || arm.material;

    // motor can
    const motor = part(new THREE.CylinderGeometry(0.085, 0.095, 0.13, 16), {
      id: `motor_${label.toLowerCase()}`, name: `${label} Motor`, color: 0x1fa8c9,
      blurb: "Brushless outrunner: the whole outer bell spins with the magnets. Speed changes hundreds of times a second steer the craft.",
      pos: [MR * sx, 0.105, MR * sz], dir: [sx * 0.5, 1, sz * 0.5],
    });
    const bellCap = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.02, 12), motor.material);
    bellCap.position.y = 0.075;
    motor.add(bellCap);
    g.add(motor);

    // prop — hub part + two pitched decorative blades
    const hub = part(new THREE.CylinderGeometry(0.032, 0.032, 0.05, 12), {
      id: `prop_${label.toLowerCase()}`, name: `${label} Propeller (${spin > 0 ? "CCW" : "CW"})`, color: 0x7cebff,
      blurb: `Spins ${spin > 0 ? "counter-clockwise" : "clockwise"} — diagonal pairs match so the reaction torques cancel. Pitch angle turns RPM into thrust.`,
      pos: [MR * sx, 0.2, MR * sz], dir: [0, 1, 0],
    });
    for (let b = 0; b < 2; b++) {
      const bladeGeo = new THREE.BoxGeometry(0.34, 0.01, 0.06);
      bladeGeo.rotateX(0.35 * spin); // blade pitch, handed to match spin
      bladeGeo.translate(0.2, 0, 0);
      const blade = new THREE.Mesh(bladeGeo, hub.material);
      blade.rotation.y = b * Math.PI;
      hub.add(blade);
    }
    g.add(hub);
    props.push({ hub, spin });

    // ESC on the arm
    g.add(part(new THREE.BoxGeometry(0.18, 0.035, 0.09), {
      id: `esc_${label.toLowerCase()}`, name: `${label} ESC`, color: 0x7cebff,
      blurb: "Electronic speed controller: chops battery DC into three-phase pulses for its motor, thousands of commutations a second.",
      pos: [0.32 * sx, 0.065, 0.32 * sz], rot: [0, yaw, 0], dir: [sx, 0.35, sz],
    }));

    // landing leg
    const leg = part(new THREE.CylinderGeometry(0.018, 0.018, 0.34, 8), {
      id: `leg_${label.toLowerCase()}`, name: `${label} Landing Leg`, color: 0x1fa8c9,
      blurb: "Splayed strut that keeps the camera and battery clear of the ground and soaks up touchdown energy.",
      pos: [0.45 * sx, -0.15, 0.45 * sz], rot: [0.32 * sz, 0, -0.32 * sx], dir: [sx * 0.5, -1, sz * 0.5],
    });
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.02, 10), leg.material);
    foot.position.y = -0.16;
    leg.add(foot);
    g.add(leg);
  }

  /* ---------------- power ---------------- */
  const battery = part(new THREE.BoxGeometry(0.5, 0.15, 0.28), {
    id: "battery", name: "LiPo Battery Pack", color: 0xffb84d,
    blurb: "4-cell lithium-polymer pack — the single heaviest component. Every gram here trades directly against flight time.",
    pos: [0, -0.12, 0], dir: [0, -1, 0],
  });
  const connector = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.06), battery.material);
  connector.position.set(0.2, 0.02, 0.16);
  battery.add(connector);
  g.add(battery);

  /* ---------------- flight controller stack ---------------- */
  const stack = [
    ["pdb", "Power Distribution Board", 0.07,
      "Splits raw battery power to all four ESCs and steps it down to clean 5 V rails for the logic boards above."],
    ["fc", "Flight Controller", 0.13,
      "The brain: a gyro sampled thousands of times a second feeds a control loop that rebalances motor thrust every cycle."],
    ["rx_vtx", "RX / Video Transmitter", 0.19,
      "Radio receiver for pilot commands plus the video downlink from the camera. Kept on top, away from power noise."],
  ];
  for (const [id, name, y, blurb] of stack) {
    g.add(part(new THREE.BoxGeometry(0.24, 0.02, 0.24), {
      id, name, color: 0x7cebff, blurb, pos: [0, y, 0], dir: [0, 1, 0],
    }));
  }
  if (plateMat) { // stack standoffs — decorative
    for (const [px, pz] of [[0.24, 0.18], [-0.24, 0.18], [-0.24, -0.18], [0.24, -0.18]]) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.26, 8), plateMat);
      post.position.set(px, 0.13, pz);
      g.add(post);
    }
  }

  /* ---------------- GPS ---------------- */
  const gps = part(new THREE.CylinderGeometry(0.09, 0.09, 0.035, 16), {
    id: "gps", name: "GPS / Compass Puck",
    blurb: "Satellite receiver and magnetometer on a mast, lifted away from motor current that would warp its compass reading.",
    pos: [-0.15, 0.42, -0.22], dir: [0, 1, -0.4],
  });
  const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.13, 8), gps.material);
  mast.position.set(-0.15, 0.335, -0.22);
  g.add(gps, mast);

  /* ---------------- camera gimbal (2-axis) ---------------- */
  const gimbalYaw = part(new THREE.CylinderGeometry(0.042, 0.042, 0.05, 12), {
    id: "gimbal_yaw", name: "Gimbal Yaw Motor",
    blurb: "First stabilization axis. A tiny brushless motor counter-rotates the camera against every turn of the airframe.",
    pos: [0, -0.03, 0.3], dir: [0, -0.4, 1],
  });
  const bracket = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.11, 0.02), gimbalYaw.material);
  bracket.position.set(0.065, -0.1, 0.3);
  g.add(gimbalYaw, bracket);

  g.add(part(new THREE.CylinderGeometry(0.032, 0.032, 0.045, 10), {
    id: "gimbal_pitch", name: "Gimbal Pitch Motor",
    blurb: "Second axis: tilts the camera nose-up or nose-down, holding the horizon while the drone itself pitches to move.",
    pos: [0.07, -0.16, 0.3], rot: [0, 0, Math.PI / 2], dir: [0.6, -0.4, 1],
  }));

  const camera = part(new THREE.BoxGeometry(0.1, 0.085, 0.09), {
    id: "camera", name: "Camera",
    blurb: "The stabilized payload. Both gimbal motors exist purely so this sensor sees a steady world despite the airframe's motion.",
    pos: [0, -0.16, 0.31], dir: [0, -0.6, 1],
  });
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.035, 12), camera.material);
  lens.rotation.x = Math.PI / 2;
  lens.position.set(0, 0, 0.06);
  camera.add(lens);
  g.add(camera);

  /* ---------------- antennas ---------------- */
  const antennaSpecs = [
    ["antenna_rc", "2.4 GHz Control Antenna", 0.09,
      "Receives the pilot's stick commands. Angled clear of the frame so the carbon plates never shadow the link."],
    ["antenna_video", "5.8 GHz Video Antenna", -0.09,
      "Transmits the live camera feed. Higher frequency carries more picture but fades faster with distance."],
  ];
  for (const [id, name, x, blurb] of antennaSpecs) {
    const ant = part(new THREE.CylinderGeometry(0.008, 0.008, 0.3, 6), {
      id, name, blurb, pos: [x, 0.4, -0.3], rot: [-0.55, 0, 0], dir: [0, 0.5, -1],
    });
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 6), ant.material);
    tip.position.y = 0.15;
    ant.add(tip);
    g.add(ant);
  }

  /* ---------------- schematic layer ---------------- */
  g.add(schematicFrame(1.6, 2.2));
  const discR = schematicRing(0.37, 0);
  discR.position.set(MR, 0.3, MR);
  const discL = schematicRing(0.37, 0);
  discL.position.set(-MR, 0.3, MR);
  g.add(discR, discL);
  g.add(dimensionLine([-MR, -0.52, MR], [MR, -0.52, MR]));                 // front motor span
  g.add(dimensionLine([MR - 0.37, 0.52, MR], [MR + 0.37, 0.52, MR]));     // prop diameter
  g.add(dimensionLine([1.08, -0.33, 0], [1.08, 0.44, 0]));                // stack height

  const tags = [
    [textSprite("CCW", 0.22), [MR, 0.58, MR]],
    [textSprite("CW", 0.22), [-MR, 0.58, MR]],
    [textSprite("FWD", 0.26), [0, -0.05, 0.72]],
    [textSprite("GPS", 0.18), [-0.15, 0.58, -0.22]],
  ];
  for (const [s, p] of tags) { s.position.set(...p); g.add(s); }

  g.scale.setScalar(0.8);

  /* ---------------- animation ---------------- */
  let clock = 0;
  return {
    group: g,
    animate(dt) {
      const step = Math.min(dt || 0.016, 0.1);
      clock += step;
      for (const p of props) p.hub.rotation.y += step * 26 * p.spin;
      camera.rotation.x = Math.sin(clock * 0.9) * 0.12; // gimbal stabilization sweep
    },
  };
});
