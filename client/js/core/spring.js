// Critically-damped spring — the ONLY easing used for 3D motion (design rule).
// const s = new Spring(0); s.target = 1; s.update(dt); use s.value.

export class Spring {
  constructor(value = 0, stiffness = 120, damping = 20) {
    this.value = value;
    this.target = value;
    this.velocity = 0;
    this.stiffness = stiffness;
    this.damping = damping;
  }
  update(dt) {
    dt = Math.min(dt, 0.05);
    const accel = (this.target - this.value) * this.stiffness - this.velocity * this.damping;
    this.velocity += accel * dt;
    this.value += this.velocity * dt;
    return this.value;
  }
  snap(v) { this.value = this.target = v; this.velocity = 0; }
  get settled() {
    return Math.abs(this.target - this.value) < 1e-4 && Math.abs(this.velocity) < 1e-4;
  }
}

export class SpringVec3 {
  constructor(x = 0, y = 0, z = 0, stiffness = 120, damping = 20) {
    this.x = new Spring(x, stiffness, damping);
    this.y = new Spring(y, stiffness, damping);
    this.z = new Spring(z, stiffness, damping);
  }
  setTarget(x, y, z) { this.x.target = x; this.y.target = y; this.z.target = z; }
  update(dt) { this.x.update(dt); this.y.update(dt); this.z.update(dt); }
  applyTo(v) { v.set(this.x.value, this.y.value, this.z.value); }
}
