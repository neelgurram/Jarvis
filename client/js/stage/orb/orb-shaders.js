// Orb v3 shader family — a LAYERED presence, not a spinning ball.
//
//   CORE     dense luminous body, internal caustic veins, bass-driven swell
//   SHELL    curl-noise displaced energy filaments flowing over the core
//   CORONA   outer particle cloud, treble-driven sparkle, bass-driven breath
//   RING     gyroscopic band with a swept comet head (reads as motion blur)
//   GROUND   contact pool + expanding shock rings on the plate below
//
// Every stage is uniform-driven from ONE shared block so the whole orb moves as
// a single organism:
//   uTime   seconds
//   uLevel  overall voice 0..1
//   uBass / uMid / uTre   band energy 0..1 (real FFT when a mic/analyser is up)
//   uEnergy state energy, uGlow state brightness
//   uColor  primary state colour, uAccent  hot inner colour
//   uW      state weights vec4(idle, listening, thinking, speaking) — smoothed,
//           so a transition CROSSFADES the behaviour instead of snapping it
//   uPulse  transient impulse 0..1 (a word landing, a barge-in, a manual pulse)
//
// COLOUR RULE (stage.js runs ACES + sRGB): every fragment shader ends with
// <tonemapping_fragment> then <colorspace_fragment>, and NO single layer is
// allowed near 1.0 — these are additive shells that stack 3-5 deep, and ACES
// desaturates anything that sums past the shoulder into white mush. Peaks here
// sit around 0.5-0.8 so the SUM lands hot without losing its hue.

export const NOISE_GLSL = /* glsl */ `
// Ashima/ijm simplex noise 3D (MIT)
vec3 mod289(vec3 x){return x - floor(x * (1.0/289.0)) * 289.0;}
vec4 mod289(vec4 x){return x - floor(x * (1.0/289.0)) * 289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+10.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159 - 0.85373472095314 * r;}
float snoise(vec3 v){
  const vec2 C = vec2(1.0/6.0, 1.0/3.0);
  const vec4 D = vec4(0.0, 0.5, 1.0, 2.0);
  vec3 i  = floor(v + dot(v, C.yyy));
  vec3 x0 = v - i + dot(i, C.xxx);
  vec3 g = step(x0.yzx, x0.xyz);
  vec3 l = 1.0 - g;
  vec3 i1 = min(g.xyz, l.zxy);
  vec3 i2 = max(g.xyz, l.zxy);
  vec3 x1 = x0 - i1 + C.xxx;
  vec3 x2 = x0 - i2 + C.yyy;
  vec3 x3 = x0 - D.yyy;
  i = mod289(i);
  vec4 p = permute(permute(permute(
      i.z + vec4(0.0, i1.z, i2.z, 1.0))
    + i.y + vec4(0.0, i1.y, i2.y, 1.0))
    + i.x + vec4(0.0, i1.x, i2.x, 1.0));
  float n_ = 0.142857142857;
  vec3 ns = n_ * D.wyz - D.xzx;
  vec4 j = p - 49.0 * floor(p * ns.z * ns.z);
  vec4 x_ = floor(j * ns.z);
  vec4 y_ = floor(j - 7.0 * x_);
  vec4 x = x_ * ns.x + ns.yyyy;
  vec4 y = y_ * ns.x + ns.yyyy;
  vec4 h = 1.0 - abs(x) - abs(y);
  vec4 b0 = vec4(x.xy, y.xy);
  vec4 b1 = vec4(x.zw, y.zw);
  vec4 s0 = floor(b0) * 2.0 + 1.0;
  vec4 s1 = floor(b1) * 2.0 + 1.0;
  vec4 sh = -step(h, vec4(0.0));
  vec4 a0 = b0.xzyw + s0.xzyw * sh.xxyy;
  vec4 a1 = b1.xzyw + s1.xzyw * sh.zzww;
  vec3 p0 = vec3(a0.xy, h.x);
  vec3 p1 = vec3(a0.zw, h.y);
  vec3 p2 = vec3(a1.xy, h.z);
  vec3 p3 = vec3(a1.zw, h.w);
  vec4 norm = taylorInvSqrt(vec4(dot(p0,p0), dot(p1,p1), dot(p2,p2), dot(p3,p3)));
  p0 *= norm.x; p1 *= norm.y; p2 *= norm.z; p3 *= norm.w;
  vec4 m = max(0.5 - vec4(dot(x0,x0), dot(x1,x1), dot(x2,x2), dot(x3,x3)), 0.0);
  m = m * m;
  return 105.0 * dot(m*m, vec4(dot(p0,x0), dot(p1,x1), dot(p2,x2), dot(p3,x3)));
}
`;

/* Shared helpers. `ridge` is the whole trick behind veins and filaments: noise
   is smooth and blobby, but 1-|noise| raised to a power isolates the ZERO
   CROSSINGS — thin bright curves that look like caustics or plasma strands. */
export const ORB_LIB = /* glsl */ `
float ridge(float n, float k) { return pow(max(1.0 - abs(n), 0.0), k); }

// Analytic gradient of the noise field by central differences. cross(grad, n)
// gives a divergence-free tangent vector — curl noise on the sphere surface,
// which is what makes the filaments FLOW instead of just wobble.
vec3 noiseGrad(vec3 p) {
  const float e = 0.15;
  return vec3(
    snoise(p + vec3(e, 0.0, 0.0)) - snoise(p - vec3(e, 0.0, 0.0)),
    snoise(p + vec3(0.0, e, 0.0)) - snoise(p - vec3(0.0, e, 0.0)),
    snoise(p + vec3(0.0, 0.0, e)) - snoise(p - vec3(0.0, 0.0, e))
  ) / (2.0 * e);
}
`;

/* ============================== CORE ==================================== */

export const CORE_VERT = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uBass;
uniform float uMid;
uniform float uEnergy;
uniform float uPulse;
uniform float uNeb;
uniform vec4  uW;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
varying float vDisp;
${NOISE_GLSL}
${ORB_LIB}
void main() {
  float t = uTime;
  // thinking churns fastest; speaking rides the voice; idle barely moves
  float churn = 0.34 + uEnergy * 0.85 + uW.z * 1.35 + uW.w * 0.30;
  vec3 drift = vec3(t * churn * 0.31, t * churn * 0.47, -t * churn * 0.23);
  vec3 q = position * (2.05 + uMid * 1.10) + drift;

  float n1 = snoise(q);
  float n2 = snoise(q * 2.37 + 7.3);
  // NEBULA: this is a star at the middle of a cloud, not a creature. The
  // surface noise that gives the solid orb its living skin turns a small bright
  // sphere into a lumpy rock, so it is damped to a slow wobble.
  float amp = (0.026 + uBass * 0.125 + uLevel * 0.045 + uPulse * 0.05)
            * mix(1.0, 0.22, uNeb);
  float d = n1 * amp + n2 * amp * 0.38;
  // listening: a slow attentive ripple crawling up the body
  d += uW.y * 0.020 * sin(position.y * 11.0 - t * 3.4);

  vec3 p = position + normal * d;
  p *= 1.0 + uBass * 0.085 + uPulse * 0.035;
  // deliberate asymmetry — a perfect sphere is what makes an orb read as dead
  p.x *= 1.0 + 0.022 * sin(t * 0.37);
  p.z *= 1.0 - 0.018 * sin(t * 0.29 + 1.1);
  p.y *= 1.0 + 0.014 * sin(t * 0.44 + 2.3);

  vDisp = d / max(amp, 1e-4);
  vObj = position;
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`;

export const CORE_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
uniform float uTime;
uniform float uLevel;
uniform float uGlow;
uniform float uBass;
uniform float uPulse;
uniform float uNeb;
uniform vec4  uW;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
varying float vDisp;
${NOISE_GLSL}
${ORB_LIB}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  float t = uTime;
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float fres = pow(1.0 - ndv, 2.6);              // crisp silhouette rim
  float core = pow(ndv, 1.35);                    // dense, bright through the middle

  // A DEFINED GLOWING BALL: a cyan body that brightens to a hot accent-tinted
  // centre, with a bright rim so the sphere shape always reads. Kept COLOURED —
  // never allowed to blow to flat white (which is what read as a fuzzy blob).
  float heat = 0.55 + uGlow * 0.40 + uLevel * 0.55 + uPulse * 0.45;
  vec3 body = mix(uColor * 0.30, uColor, core);
  vec3 hot  = mix(uColor, uAccent, pow(core, 3.0)) * (0.65 + heat * 0.85);
  vec3 col  = mix(body, hot, pow(core, 2.0));
  col += uAccent * fres * 0.55;                  // luminous rim
  // a slow internal shimmer so it feels alive, not static — smooth, not sparkly
  vec3 cp = vObj * 2.1 + vec3(0.0, t * 0.14, 0.0);
  float shimmer = 0.5 + 0.5 * snoise(cp);
  col += uColor * shimmer * 0.07 * (0.5 + uLevel);
  // listening ripple, kept subtle
  col += uColor * uW.y * 0.10 * sin(vObj.y * 10.0 - t * 3.2);

  float a = clamp(0.88 + fres * 0.12, 0.0, 1.0); // solid body + glowing rim

  // NEBULA: a nucleus, not an object with a surface. The hard fresnel rim drew
  // a bright outline that made it read as a solid pebble sitting in front of
  // the cloud; here the body runs hot in the middle and dissolves at the limb
  // so the embers appear to continue through it.
  if (uNeb > 0.5) {
    // Kept UNDER the clip point: at 0.85 + heat * 1.15 every channel saturated
    // and the nucleus became a white sticker with a hard edge. A star reads as
    // hot because of the colour ramp around it, not because it is pure white.
    vec3 star = mix(uAccent, vec3(1.0, 0.93, 0.78), pow(core, 2.2));
    col = star * (0.42 + heat * 0.46);
    col = mix(uAccent * 0.55, col, pow(core, 0.7));
    // A long limb fade: the embers should appear to pass through the nucleus
    // rather than stopping at a drawn boundary.
    a = smoothstep(0.0, 0.78, ndv) * 0.95;
  }
  gl_FragColor = vec4(col, a);
  // stage.js runs ACES + sRGB output — custom shaders must encode themselves.
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/* ============================== SHELL =================================== */

export const SHELL_VERT = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uBass;
uniform float uMid;
uniform float uEnergy;
uniform float uPulse;
uniform vec4  uW;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
varying float vFlow;
${NOISE_GLSL}
${ORB_LIB}
void main() {
  float t = uTime;
  float turb = 0.50 + uMid * 1.45 + uW.z * 0.85 + uW.w * 0.55;

  vec3 fp = position * 1.9 + vec3(t * 0.23, -t * 0.17, t * 0.11);
  vec3 g = noiseGrad(fp);
  vec3 curl = cross(g, normal);
  float cl = length(curl);
  curl /= max(cl, 1e-4);

  float amp = 0.032 + uMid * 0.10 + uLevel * 0.038 + uPulse * 0.04;
  float rn = snoise(position * 2.6 + vec3(-t * 0.31, t * 0.19, t * 0.26));

  vec3 p = position + curl * (amp * turb * 0.60) + normal * (rn * amp * 0.85);
  p *= 1.0 + uBass * 0.055 + uPulse * 0.03;

  vFlow = clamp(cl * 0.35, 0.0, 1.0);
  vObj = position;
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`;

export const SHELL_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
uniform float uTime;
uniform float uLevel;
uniform float uGlow;
uniform float uMid;
uniform float uPulse;
uniform vec4  uW;
varying vec3 vNormal;
varying vec3 vView;
varying vec3 vObj;
varying float vFlow;
${NOISE_GLSL}
${ORB_LIB}
void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(vView);
  float fres = pow(1.0 - abs(dot(N, V)), 2.6);
  float t = uTime;

  vec3 sp = vObj * 3.0 + vec3(t * 0.26, -t * 0.34, t * 0.15);
  float f1 = snoise(sp);
  float f2 = snoise(sp * 2.2 - vec3(t * 0.42));
  // idle keeps the strands tight and few; energy fattens and multiplies them
  float sharp = 8.5 - uMid * 3.0 - uW.w * 1.5;
  float strand = ridge(f1 * 0.78 + f2 * 0.34, max(sharp, 3.0));

  float lift = 0.30 + uLevel * 0.55 + uPulse * 0.45;
  vec3 col = mix(uColor, uAccent, strand * 0.55) * (0.30 + strand * 0.70 + fres * 0.42);

  float a = strand * (0.13 + lift * 0.20) + fres * 0.075 + vFlow * 0.02;
  a *= 0.45 + uGlow * 0.55;
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/* ============================== CORONA ================================== */

export const CORONA_VERT = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uBass;
uniform float uMid;
uniform float uTre;
uniform float uPulse;
uniform float uSize;
uniform vec4  uW;
attribute float aSeed;
varying float vTw;
varying float vRad;
varying float vDepth;
${NOISE_GLSL}
void main() {
  float t = uTime;
  vec3 p = position;

  // differential rotation: outer shells lag, so the cloud shears like a nebula
  float r = length(p);
  float sp = (0.10 + uMid * 0.42 + uW.z * 0.50) * (1.35 - r * 0.55);
  float ang = t * sp + aSeed * 0.6;
  float ca = cos(ang), sa = sin(ang);
  p = vec3(p.x * ca - p.z * sa, p.y, p.x * sa + p.z * ca);

  vec3 n = vec3(
    snoise(p * 1.7 + vec3(t * 0.20, aSeed, 0.0)),
    snoise(p * 1.7 + vec3(0.0, t * 0.23, aSeed)),
    snoise(p * 1.7 + vec3(aSeed, 0.0, t * 0.18))
  );
  p += n * (0.040 + uMid * 0.085 + uPulse * 0.05);

  float breathe = 1.0 + uBass * 0.20 + uPulse * 0.28 + 0.035 * sin(t * 1.2 + aSeed * 5.0);
  p *= breathe;

  // treble sharpens the twinkle into a sparkle instead of a slow throb
  float sparkle = 0.5 + 0.5 * sin(t * (2.1 + fract(aSeed) * 7.0) + aSeed * 11.0);
  vTw = pow(sparkle, 1.0 + (1.0 - uTre) * 3.5) * (0.30 + uLevel * 0.75 + uTre * 0.70);
  vRad = clamp((r - 0.55) * 2.2, 0.0, 1.0);

  vec4 mv = modelViewMatrix * vec4(p, 1.0);

  // DEPTH. Every layer of this orb is additive, so nothing can ever hide
  // anything and the whole thing sums to a flat disc of light. The cheapest
  // real volume cue is to treat the cloud as if it were self-shadowing: an
  // ember on the FAR side of the nucleus is seen through the whole body of the
  // cloud, so it arrives dimmer and cooler than one on the near side. That
  // front-to-back gradient is what makes a sphere of points read as a sphere.
  vec4 centre = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  vDepth = clamp((mv.z - centre.z) / max(0.001, length(position)) * 0.5 + 0.5, 0.0, 1.0);
  vTw *= mix(0.52, 1.0, vDepth);

  gl_PointSize = uSize * (0.72 + uTre * 1.35 + uPulse * 1.10) * (26.0 / -mv.z)
               * mix(0.82, 1.0, vDepth);
  gl_Position = projectionMatrix * mv;
}
`;

export const CORONA_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uAccent;
varying float vTw;
varying float vRad;
varying float vDepth;
void main() {
  float d = length(gl_PointCoord - 0.5);
  if (d > 0.5) discard;
  float fall = 1.0 - d * 2.0;
  float a = fall * fall * vTw * 0.62 * mix(0.62, 1.0, vDepth);
  // Far embers also cool toward the body colour while near ones keep the hot
  // accent — atmospheric perspective, the other half of the depth cue.
  vec3 col = mix(uAccent, uColor, clamp(vRad + (1.0 - vDepth) * 0.55, 0.0, 1.0))
           * (0.55 + vTw * 0.55);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/* =============================== RINGS ================================== */
/* TorusGeometry lays uv.x around the main circle, so fract(uv.x - t) is a head
   sweeping the band. A long exponential tail behind it reads as motion blur
   without a single extra draw call. */

export const RING_VERT = /* glsl */ `
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vUv = uv;
  vNormal = normalize(normalMatrix * normal);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}
`;

export const RING_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
uniform float uTime;
uniform float uLevel;
uniform float uGlow;
uniform float uPulse;
uniform float uSpeed;
uniform float uPhase;
uniform float uHeads;
uniform float uOpacity;
varying vec2 vUv;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  float sweep = fract(vUv.x * uHeads - uTime * uSpeed + uPhase);
  // A tighter, dimmer head. At gain 1.0 the comet crest drove the colour past
  // 1.0 on every channel and clipped to flat white — a white streak across a
  // gold orb. Keeping the crest under the clip point is what preserves the hue.
  float head = pow(1.0 - sweep, 6.0) * 0.55;   // bright leading edge
  float tail = pow(1.0 - sweep, 1.6) * 0.28;   // smeared trail behind it
  float band = 0.14 + head + tail;

  float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 1.5);
  vec3 col = mix(uColor, uAccent, head * 0.5) * (0.38 + band * 0.44 + rim * 0.16);

  float a = uOpacity * band * (0.55 + uGlow * 0.45 + uLevel * 0.35 + uPulse * 0.5);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/* =============================== GROUND ================================= */
/* Contact pool on the plate under the orb: a soft light pool, a darker
   occlusion bite so it isn't a sticker, and shock rings that ride the bass. */

export const GROUND_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const GROUND_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
uniform float uTime;
uniform float uLevel;
uniform float uBass;
uniform float uGlow;
uniform float uPulse;
varying vec2 vUv;
void main() {
  vec2 d = vUv - 0.5;
  float r = length(d) * 2.0;
  if (r > 1.0) discard;

  float pool = pow(1.0 - r, 2.6);
  float hot  = pow(1.0 - r, 9.0);
  // expanding rings, faster and brighter when he is loud
  float ripple = 0.5 + 0.5 * sin(r * 16.0 - uTime * (1.1 + uBass * 3.0));
  ripple *= smoothstep(1.0, 0.25, r) * (0.10 + uBass * 0.30 + uPulse * 0.35);

  vec3 col = uColor * (pool * 0.55 + ripple) + uAccent * hot * (0.28 + uLevel * 0.35);
  float a = (pool * 0.42 + hot * 0.30 + ripple * 0.5) * (0.35 + uGlow * 0.5 + uLevel * 0.3);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/* Back-compat aliases: anything still importing the v2 halo names gets the
   corona instead of a hard module error. */
export const HALO_VERT = CORONA_VERT;
export const HALO_FRAG = CORONA_FRAG;

/* =====================================================================
   GLOW HALO — the missing piece. A camera-facing radial-gradient billboard
   that makes the orb read as an ACTUAL LIGHT SOURCE bleeding into the air,
   independent of the bloom post-pass (which is off on MED/LOW hardware). Two
   instances stack: a wide soft atmosphere + a tight bright core-glow. Additive,
   depthWrite off, hue held moderate so the SUM lands luminous, not white.
   uWidth = falloff exponent (small = wide, large = tight); uGain = layer bright.
   ===================================================================== */
export const GLOW_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const GLOW_FRAG = /* glsl */ `
uniform vec3  uColor;
uniform vec3  uAccent;
uniform float uGlow;
uniform float uLevel;
uniform float uPulse;
uniform float uTime;
uniform float uWidth;
uniform float uGain;
varying vec2 vUv;
void main() {
  vec2 p = (vUv - 0.5) * 2.0;
  float d = length(p);
  if (d >= 1.0) discard;                       // clean circular edge
  float g   = pow(clamp(1.0 - d, 0.0, 1.0), uWidth);        // radial falloff
  float hot = pow(clamp(1.0 - d, 0.0, 1.0), uWidth * 2.6);  // hotter centre
  vec3  col = mix(uColor, uAccent, hot);
  float breath = 0.88 + 0.12 * sin(uTime * 1.7);
  float bright = (0.32 + uGlow * 0.55 + uLevel * 0.65 + uPulse * 0.5) * breath * uGain;
  float a = g * bright;
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
