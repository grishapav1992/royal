// Thor as a textured 2D mesh. Two painted poses (at rest with the hammer down, and the hammer raised
// in lightning) are deformed by soft weight regions, like a bone rig: breathing, a slow sway, the cape in the
// wind, the head and the hammer arm. A strike blends from rest into the raised pose with a wind-up and a recoil.
// It is illustration animation on a flat painting, not a 3D character or physics.
import { THOR_IDLE, THOR_STRIKE } from './story';

const vertex = String.raw`
attribute vec2 a_uv;
varying vec2 v_uv;
uniform float u_pose,u_time,u_motion,u_arm,u_recoil,u_breath;
uniform vec4 u_rect;
float band(float v,float a,float b,float c,float d){return smoothstep(a,b,v)*(1.0-smoothstep(c,d,v));}
vec2 turn(vec2 p,vec2 pivot,float angle){float c=cos(angle),s=sin(angle);vec2 q=(p-pivot)*vec2(1.0,1.375);return pivot+vec2(c*q.x-s*q.y,(s*q.x+c*q.y)/1.375);}
void main(){
  v_uv=a_uv;vec2 p=a_uv;float t=u_time,m=u_motion;
  float planted=1.0-smoothstep(.84,.97,a_uv.y);
  if(u_pose<.5){
    // At rest: breathing chest, head turning, the hammer arm swaying from the shoulder, the cape moving.
    float torso=band(a_uv.y,.12,.2,.46,.58)*band(a_uv.x,.22,.3,.82,.9);
    p.x+=(p.x-.57)*torso*u_breath*.012*m;p.y-=torso*(u_breath+1.0)*.0028*m;
    float head=(1.0-smoothstep(.13,.19,a_uv.y))*band(a_uv.x,.42,.48,.72,.78);
    p=turn(p,vec2(.58,.15),(sin(t*.43)*.022+u_arm*.03)*head*m);
    float arm=band(a_uv.x,.12,.2,.47,.54)*band(a_uv.y,.21,.29,.72,.8);
    p=turn(p,vec2(.36,.24),(sin(t*.9+.7)*.018-u_arm*.16)*arm*m);
    float fist=band(a_uv.x,.73,.79,.96,1.0)*band(a_uv.y,.3,.38,.6,.66);
    p=turn(p,vec2(.76,.25),(sin(t*.9+2.1)*.012+u_arm*.05)*fist*m);
    float cape=max(1.0-smoothstep(.13,.3,a_uv.x),smoothstep(.8,.93,a_uv.x))*smoothstep(.28,.62,a_uv.y)*(1.0-smoothstep(.9,.99,a_uv.y));
    p.x+=cape*(sin(t*1.25+a_uv.y*7.0)*.007+sin(t*2.3+a_uv.y*13.0)*.0025)*m;
    p.y-=cape*sin(t*1.25+a_uv.y*7.0+1.3)*.003*m;
    p.y-=u_arm*.004*(1.0-smoothstep(.2,.6,a_uv.y))*m;
  }else{
    // Hammer raised: recoil of the striking arm, the head thrown back, the cape lifted by the blast.
    float arm=band(a_uv.x,.2,.28,.78,.86)*(1.0-smoothstep(.27,.38,a_uv.y));
    p=turn(p,vec2(.43,.25),(u_recoil*.2+sin(t*3.1)*.006)*arm*m);
    float head=band(a_uv.x,.52,.57,.74,.79)*band(a_uv.y,.18,.22,.33,.37);
    p=turn(p,vec2(.63,.33),(u_recoil*-.05+sin(t*.6)*.012)*head*m);
    float hand=band(a_uv.x,.82,.88,1.0,1.1)*band(a_uv.y,.44,.48,.6,.64);
    p=turn(p,vec2(.8,.47),(sin(t*1.7)*.02-u_recoil*.05)*hand*m);
    float cape=(1.0-smoothstep(.2,.4,a_uv.x))*smoothstep(.24,.5,a_uv.y)*(1.0-smoothstep(.86,.97,a_uv.y));
    p.x+=cape*(sin(t*2.1+a_uv.y*8.0)*.009-u_recoil*.03)*m;
    p.y-=cape*(sin(t*2.1+a_uv.y*8.0+1.0)*.004+u_recoil*.01)*m;
    float torso=band(a_uv.y,.3,.38,.62,.72)*band(a_uv.x,.35,.42,.85,.92);
    p.x+=(p.x-.66)*torso*u_breath*.01*m;
  }
  p.x+=(1.0-a_uv.y)*sin(t*.5)*.004*m*planted;
  vec2 clip=vec2(u_rect.x+p.x*u_rect.z,u_rect.y-p.y*u_rect.w);
  gl_Position=vec4(clip,0,1);
}`;

const fragment = String.raw`
precision mediump float;
varying vec2 v_uv;
uniform sampler2D u_image;
uniform float u_alpha,u_glow,u_side,u_flicker;
void main(){
  vec4 c=texture2D(u_image,v_uv);
  vec3 rgb=c.rgb;
  // Lightning and the hammer's runes glow brighter on blue-white pixels only, so skin and leather keep their colour.
  float blue=clamp((c.b-max(c.r,c.g*.85))*3.0,0.0,1.0)*smoothstep(.5,.85,c.b);
  vec2 head=u_side<.5?vec2(.44,.62):vec2(.61,.11);
  float near=1.0-smoothstep(.0,u_side<.5?.12:.42,distance(v_uv*vec2(1.0,1.375),head*vec2(1.0,1.375)));
  rgb+=vec3(.45,.75,1.0)*blue*near*u_glow*u_flicker*1.4;
  gl_FragColor=vec4(rgb*c.a*u_alpha,c.a*u_alpha);
}`;

type Pose = 'idle' | 'strike';
// Feet stay planted: both paintings are drawn at one scale, bottom aligned, the raised pose shifted so the belts line up.
const POSE_SIZE: Readonly<Record<Pose, [number, number]>> = { idle: [654, 900], strike: [717, 900] };
const STRIKE_SHIFT = -0.075;
const RISE = 110, FALL = 280;

export class ThorRig {
  readonly element: HTMLElement;
  private canvas: HTMLCanvasElement;
  private fallback: Record<Pose, HTMLImageElement>;
  private storm: HTMLElement;
  private gl: WebGLRenderingContext | null = null;
  private program?: WebGLProgram;
  private buffer?: WebGLBuffer;
  private textures = new Map<Pose, WebGLTexture>();
  private images = new Map<Pose, HTMLImageElement>();
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  private count = 0;
  private handle = 0;
  private previous = 0;
  private clock = 0;
  private paused = false;
  private reduced = false;
  private disposed = false;
  private ready = false;
  private failure = '';
  /** Strike envelope: when it started and how long the raised pose is held. */
  private strikeAt = -1e9;
  private hold = 0;
  private strikes = 0;
  private resize = new ResizeObserver(() => this.fit());
  private lost = (event: Event) => { event.preventDefault(); this.ready = false; this.showFallback(); };
  private restored = () => { if (!this.disposed) { this.initialize(); this.draw(); } };

  constructor(doc: Document, label: string) {
    this.element = doc.createElement('div');
    this.element.className = 'th-thor';
    this.element.setAttribute('role', 'img');
    this.element.setAttribute('aria-label', label);
    const make = (pose: Pose) => { const img = doc.createElement('img'); img.className = 'th-thor-img th-thor-' + pose; img.alt = ''; img.draggable = false; img.src = pose === 'idle' ? THOR_IDLE : THOR_STRIKE; return img; };
    this.fallback = { idle: make('idle'), strike: make('strike') };
    this.canvas = doc.createElement('canvas');
    this.canvas.className = 'th-thor-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.storm = doc.createElement('div');
    this.storm.className = 'th-storm';
    this.element.append(this.fallback.idle, this.fallback.strike, this.canvas, this.storm);
    this.canvas.addEventListener('webglcontextlost', this.lost);
    this.canvas.addEventListener('webglcontextrestored', this.restored);
    for (const pose of ['idle', 'strike'] as const) {
      const img = new Image();
      img.onload = () => { if (!this.disposed) { this.upload(pose, img); this.draw(); } };
      this.images.set(pose, img);
      img.src = pose === 'idle' ? THOR_IDLE : THOR_STRIKE;
    }
    this.initialize();
    this.resize.observe(this.element);
    this.showFallback();
  }

  private showFallback() { this.canvas.hidden = true; this.element.dataset.renderer = 'image'; }

  private shader(gl: WebGLRenderingContext, kind: number, source: string) {
    const shader = gl.createShader(kind);
    if (!shader) throw Error('Thor shader unavailable');
    gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { const log = gl.getShaderInfoLog(shader); gl.deleteShader(shader); throw Error('Thor shader compilation failed: ' + log); }
    return shader;
  }

  private initialize() {
    try {
      const gl = this.canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true, depth: false, stencil: false });
      if (!gl) return;
      this.gl = gl; this.textures.clear();
      const vs = this.shader(gl, gl.VERTEX_SHADER, vertex), fs = this.shader(gl, gl.FRAGMENT_SHADER, fragment), program = gl.createProgram();
      if (!program) throw Error('Thor program unavailable');
      gl.attachShader(program, vs); gl.attachShader(program, fs); gl.linkProgram(program); gl.deleteShader(vs); gl.deleteShader(fs);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('Thor program linking failed');
      this.program = program; gl.useProgram(program);
      const uv: number[] = [], cols = 28, rows = 40;
      for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++)
        uv.push(x / cols, y / rows, (x + 1) / cols, y / rows, x / cols, (y + 1) / rows, x / cols, (y + 1) / rows, (x + 1) / cols, y / rows, (x + 1) / cols, (y + 1) / rows);
      this.count = uv.length / 2;
      this.buffer = gl.createBuffer() ?? undefined;
      if (!this.buffer) throw Error('Thor buffer unavailable');
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uv), gl.STATIC_DRAW);
      const at = gl.getAttribLocation(program, 'a_uv'); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, 2, gl.FLOAT, false, 0, 0);
      for (const name of ['pose', 'time', 'motion', 'arm', 'recoil', 'breath', 'rect', 'image', 'alpha', 'glow', 'side', 'flicker']) this.uniforms[name] = gl.getUniformLocation(program, 'u_' + name);
      gl.uniform1i(this.uniforms.image, 0);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.clearColor(0, 0, 0, 0);
      for (const [pose, img] of this.images) if (img.complete && img.naturalWidth) this.upload(pose, img);
      this.fit();
    } catch (error) { this.failure = String(error); this.release(); this.gl = null; this.ready = false; this.showFallback(); }
  }

  private upload(pose: Pose, img: HTMLImageElement) {
    const gl = this.gl;
    if (!gl || gl.isContextLost() || !this.program) return;
    const texture = gl.createTexture();
    if (!texture) return;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.textures.set(pose, texture);
  }

  private fit() {
    const box = this.element.getBoundingClientRect(), ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(box.width * ratio)), height = Math.max(1, Math.round(box.height * ratio));
    if (this.canvas.width !== width || this.canvas.height !== height) { this.canvas.width = width; this.canvas.height = height; }
    this.gl?.viewport(0, 0, width, height);
    this.draw();
  }

  /** Pose rectangle in clip space: x, top y, width, height. */
  private rect(pose: Pose): [number, number, number, number] {
    const [iw, ih] = POSE_SIZE.idle, W = this.canvas.width, H = this.canvas.height;
    const scale = Math.min(W / iw, H / ih), [pw, ph] = POSE_SIZE[pose];
    const width = pw * scale, height = ph * scale;
    const left = (W - iw * scale) / 2 + (pose === 'strike' ? STRIKE_SHIFT * width : 0), top = H - height;
    return [left / W * 2 - 1, 1 - top / H * 2, width / W * 2, height / H * 2];
  }

  /** Raised-pose weight and the arm and recoil parameters at the current clock. */
  private envelope() {
    const t = this.clock - this.strikeAt;
    if (t < 0 || t > RISE + this.hold + FALL) return { mix: 0, arm: 0, recoil: 0, glow: 0 };
    const ease = (x: number) => 1 - (1 - x) ** 3;
    if (t < RISE) { const x = t / RISE; return { mix: ease(x), arm: ease(x), recoil: 1 - x * .4, glow: x }; }
    if (t < RISE + this.hold) {
      const x = (t - RISE) / Math.max(1, this.hold);
      // The recoil settles with a small overshoot, like a blow that lands.
      const recoil = .6 * Math.exp(-x * 7) * Math.cos(x * 9);
      return { mix: 1, arm: 1, recoil, glow: 1 };
    }
    const x = (t - RISE - this.hold) / FALL;
    return { mix: 1 - ease(x), arm: 1 - ease(x), recoil: 0, glow: 1 - x };
  }

  private draw() {
    if (this.disposed) return;
    const gl = this.gl, idle = this.textures.get('idle'), strike = this.textures.get('strike');
    const { mix, arm, recoil, glow } = this.envelope();
    this.element.dataset.pose = mix > .5 ? 'strike' : 'idle';
    if (!gl || gl.isContextLost() || !this.program || !idle || !strike) { this.showFallback(); return; }
    if (!this.ready) { this.ready = true; this.canvas.hidden = false; this.element.dataset.renderer = 'mesh'; }
    const motion = this.reduced ? 0 : 1, time = this.clock / 1000, breath = Math.sin(time * 1.6);
    gl.useProgram(this.program); gl.clear(gl.COLOR_BUFFER_BIT); gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(this.uniforms.time, time); gl.uniform1f(this.uniforms.motion, motion); gl.uniform1f(this.uniforms.breath, breath);
    gl.uniform1f(this.uniforms.arm, arm); gl.uniform1f(this.uniforms.recoil, recoil);
    gl.uniform1f(this.uniforms.flicker, this.reduced ? 1 : .75 + .25 * Math.sin(time * 37) * Math.sin(time * 23));
    const pass = (pose: Pose, texture: WebGLTexture, alpha: number, shine: number) => {
      if (alpha <= .001) return;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1f(this.uniforms.pose, pose === 'idle' ? 0 : 1); gl.uniform1f(this.uniforms.side, pose === 'idle' ? 0 : 1);
      gl.uniform4f(this.uniforms.rect, ...this.rect(pose));
      gl.uniform1f(this.uniforms.alpha, alpha); gl.uniform1f(this.uniforms.glow, shine);
      gl.drawArrays(gl.TRIANGLES, 0, this.count);
    };
    // The hammer's runes pulse faintly at rest; the lightning burns at full strength during a strike.
    pass('idle', idle, 1 - mix, .18 + .12 * Math.sin(time * 2.2));
    pass('strike', strike, mix, .35 + .65 * glow);
  }

  private frame = (now: number) => {
    this.handle = 0;
    if (this.disposed || this.paused) return;
    const dt = this.previous ? Math.min(80, now - this.previous) : 0;
    this.previous = now; this.clock += dt;
    this.draw();
    this.handle = requestAnimationFrame(this.frame);
  };
  private run() { if (!this.handle && !this.paused && !this.reduced && !this.disposed) { this.previous = 0; this.handle = requestAnimationFrame(this.frame); } }

  /** Raise the hammer for `holdMs` with a flash of the storm. Calling again during a strike restarts the hold. */
  strike(holdMs = 420) {
    if (this.disposed || this.paused) return;
    // Reduced motion keeps Thor at rest; the storm flash alone marks the event.
    if (this.reduced) { this.strikes++; this.element.classList.remove('th-storming'); void this.element.offsetWidth; this.element.classList.add('th-storming'); return; }
    const t = this.clock - this.strikeAt, inside = t >= 0 && t < RISE + this.hold;
    this.strikeAt = inside ? this.clock - RISE : this.clock;
    this.hold = Math.max(120, holdMs);
    this.strikes++;
    this.element.classList.remove('th-storming'); void this.element.offsetWidth; this.element.classList.add('th-storming');
    this.element.classList.add('th-hit');
    const total = RISE + this.hold;
    setTimeout(() => { if (!this.disposed && this.clock - this.strikeAt >= total - 40) this.element.classList.remove('th-hit'); }, total + 20);
    this.run();
  }

  /** Stop at the rest pose at once: skipping a round or pausing must not leave the hammer raised. */
  rest() { this.strikeAt = -1e9; this.element.classList.remove('th-hit', 'th-storming'); this.draw(); }

  setPaused(paused: boolean) {
    this.paused = paused;
    if (paused) { cancelAnimationFrame(this.handle); this.handle = 0; this.rest(); } else this.run();
  }
  setReduced(reduced: boolean) {
    this.reduced = reduced;
    if (reduced) { cancelAnimationFrame(this.handle); this.handle = 0; this.rest(); } else this.run();
  }

  getState() { return { renderer: this.ready ? 'mesh' : 'image', pose: this.element.dataset.pose, strikes: this.strikes, clockMs: this.clock, running: !!this.handle, failure: this.failure, paused: this.paused, reduced: this.reduced, disposed: this.disposed }; }

  private release() {
    const gl = this.gl;
    if (!gl) return;
    for (const texture of this.textures.values()) gl.deleteTexture(texture);
    this.textures.clear();
    if (this.buffer) gl.deleteBuffer(this.buffer);
    if (this.program) gl.deleteProgram(this.program);
    this.buffer = undefined; this.program = undefined;
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.handle); this.handle = 0;
    this.resize.disconnect();
    this.canvas.removeEventListener('webglcontextlost', this.lost);
    this.canvas.removeEventListener('webglcontextrestored', this.restored);
    for (const img of this.images.values()) img.onload = null;
    this.images.clear();
    this.release();
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
    this.element.remove();
  }
}
