// GPU post-processing overlay for the emulator canvas.
// Keeps the original canvas untouched and renders an enhanced WebGL copy above it.
const VERT = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uSrc;
uniform vec2 uOut;
uniform float uScan;
uniform float uGrid;
uniform float uCurve;
uniform float uBloom;
uniform float uVignette;
uniform float uBright;
uniform float uContrast;
uniform float uSat;
uniform float uWarm;
uniform float uSharp;
uniform float uMode;
uniform float uTime;

vec3 fetch(vec2 uv) {
  return texture2D(uTex, clamp(uv, 0.0, 1.0)).rgb;
}

vec3 sharpen(vec3 c, vec2 uv) {
  vec2 tx = 1.0 / uSrc;
  vec3 blur = (
    fetch(uv + vec2(tx.x, 0.0)) +
    fetch(uv - vec2(tx.x, 0.0)) +
    fetch(uv + vec2(0.0, tx.y)) +
    fetch(uv - vec2(0.0, tx.y))
  ) * 0.25;
  return clamp(c + (c - blur) * uSharp * 1.7, 0.0, 1.0);
}

vec3 bloomAt(vec2 uv) {
  vec2 tx = 1.0 / uSrc;
  vec3 g = (
    fetch(uv + vec2(tx.x * 2.5, 0.0)) +
    fetch(uv + vec2(tx.x * 1.77, tx.y * 1.77)) +
    fetch(uv + vec2(0.0, tx.y * 2.5)) +
    fetch(uv - vec2(tx.x * 1.77, tx.y * 1.77)) +
    fetch(uv - vec2(tx.x * 2.5, 0.0)) +
    fetch(uv - vec2(tx.x * 1.77, -tx.y * 1.77)) +
    fetch(uv - vec2(0.0, tx.y * 2.5)) +
    fetch(uv + vec2(tx.x * 1.77, -tx.y * 1.77))
  ) / 8.0;
  float lum = dot(g, vec3(0.299, 0.587, 0.114));
  return max(g - 0.42, 0.0) * uBloom * 1.6 + g * lum * lum * uBloom * 0.35;
}

void main() {
  vec2 uv = vUv;
  if (uMode > 3.5 && uCurve > 0.0001) {
    vec2 c = uv - 0.5;
    float r2 = dot(c, c);
    uv = 0.5 + c * (1.0 + uCurve * r2 * 2.2);
  }
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
    gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }

  vec2 texel = 1.0 / uSrc;
  vec3 col;

  if (uMode < 1.5) {
    // Sharp-bilinear: snap to source pixel centers, then unsharp mask.
    vec2 p = (floor(uv * uSrc) + 0.5) * texel;
    col = sharpen(texture2D(uTex, p).rgb, p);
  } else if (uMode < 2.5) {
    // Smooth studio upscale.
    col = sharpen(texture2D(uTex, uv).rgb, uv);
    col += bloomAt(uv) * 0.45;
  } else if (uMode < 3.5) {
    // LCD grid + soft glow.
    vec2 p = (floor(uv * uSrc) + 0.5) * texel;
    vec3 sharp = texture2D(uTex, p).rgb;
    vec3 smoothCol = texture2D(uTex, uv).rgb;
    col = mix(sharp, smoothCol, 0.35);
    col = sharpen(col, p);
    col += bloomAt(uv) * 0.6;

    vec2 f = fract(uv * uSrc);
    float gx = smoothstep(0.0, 0.16, min(f.x, 1.0 - f.x));
    float gy = smoothstep(0.0, 0.16, min(f.y, 1.0 - f.y));
    float cell = mix(1.0, 0.45 + 0.55 * gx * gy, uGrid);
    col *= cell;
    float row = 0.5 + 0.5 * sin(6.2831853 * uv.y * uSrc.y - 1.5707963);
    col *= mix(1.0, 0.82 + 0.18 * row, uScan);
  } else if (uMode < 4.5) {
    // CRT scanlines + aperture mask + curvature + bloom.
    col = texture2D(uTex, uv).rgb;
    col = sharpen(col, uv);
    col += bloomAt(uv);

    float row = 0.5 + 0.5 * sin(6.2831853 * uv.y * uSrc.y - 1.5707963);
    float scanMul = mix(1.0, 0.66 + 0.34 * row, uScan);
    col *= scanMul;

    float sub = mod(floor(uv.x * uSrc.x * 3.0), 3.0);
    vec3 mask = sub < 0.5 ? vec3(1.06, 0.96, 0.96) : (sub < 1.5 ? vec3(0.96, 1.06, 0.96) : vec3(0.96, 0.96, 1.06));
    col *= mix(vec3(1.0), mask, 0.5);
  } else {
    // Cinema: smooth + bloom + subtle grain + warm grade.
    col = sharpen(texture2D(uTex, uv).rgb, uv);
    col += bloomAt(uv) * 1.15;
    float grain = fract(sin(dot(uv * vec2(1024.0, 768.0) + uTime, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
    col += grain * 0.022;
  }

  col *= uBright;
  col = (col - 0.5) * uContrast + 0.5;
  float luma = dot(col, vec3(0.299, 0.587, 0.114));
  col = mix(vec3(luma), col, uSat);
  col.r += uWarm * 0.16 * (1.0 - col.r);
  col.b -= uWarm * 0.1 * col.b;

  vec2 vc = uv - 0.5;
  float vig = 1.0 - uVignette * smoothstep(0.12, 0.72, length(vc));
  col *= vig;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

const MODE_CODE = { sharp: 1, smooth: 2, lcd: 3, crt: 4, cinema: 5 };

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed: ${log}`);
  }
  return shader;
}

function createProgram(gl) {
  const vs = compile(gl, gl.VERTEX_SHADER, VERT);
  const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
  const prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(`Program link failed: ${gl.getProgramInfoLog(prog)}`);
  }
  return prog;
}

export class FxOverlay {
  constructor() {
    this.canvas = null;
    this.gl = null;
    this.program = null;
    this.texture = null;
    this.uniforms = {};
    this.source = null;
    this.config = null;
    this.running = false;
    this.raf = 0;
    this.startTime = performance.now();
    this.supported = true;
    this.frames = 0;
  }

  ensureCanvas() {
    if (this.canvas) return;
    this.canvas = document.createElement("canvas");
    this.canvas.id = "fxCanvas";
    this.canvas.setAttribute("aria-hidden", "true");
    Object.assign(this.canvas.style, {
      position: "fixed",
      pointerEvents: "none",
      display: "none",
      zIndex: "6",
      borderRadius: "inherit",
      background: "#000",
    });
    document.body.appendChild(this.canvas);
    try {
      const gl = this.canvas.getContext("webgl", { alpha: false, antialias: false, preserveDrawingBuffer: true });
      if (!gl) throw new Error("WebGL unavailable");
      this.gl = gl;
      this.program = createProgram(gl);
      this.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);

      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const loc = gl.getAttribLocation(this.program, "aPos");
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

      gl.useProgram(this.program);
      const names = [
        "uTex", "uSrc", "uOut", "uScan", "uGrid", "uCurve", "uBloom", "uVignette",
        "uBright", "uContrast", "uSat", "uWarm", "uSharp", "uMode", "uTime",
      ];
      for (const n of names) this.uniforms[n] = gl.getUniformLocation(this.program, n);
      gl.uniform1i(this.uniforms.uTex, 0);

      this.canvas.addEventListener("webglcontextlost", (e) => {
        e.preventDefault();
        this.supported = false;
      });
    } catch (err) {
      console.warn("[FX] disabled:", err.message);
      this.supported = false;
    }
  }

  findSource() {
    const candidates = [...document.querySelectorAll("#game canvas")].filter((c) => c !== this.canvas);
    if (candidates.length === 0) return null;
    let best = null;
    let bestArea = 0;
    for (const c of candidates) {
      const rect = c.getBoundingClientRect();
      const area = rect.width * rect.height;
      if (area > bestArea && rect.width > 16 && rect.height > 16) {
        best = c;
        bestArea = area;
      }
    }
    return best;
  }

  // Called with the graphics settings section.
  update(graphics) {
    this.config = graphics;
    const active = graphics && graphics.shader !== "off" && graphics.preset !== "off" && MODE_CODE[graphics.shader];
    if (!active || !this.supported) {
      this.hide();
      return;
    }
    this.ensureCanvas();
    if (!this.supported) {
      this.hide();
      return;
    }
    this.active = true;
    this.canvas.style.display = "block";
    if (!this.running) this.loop();
  }

  hide() {
    this.active = false;
    if (this.canvas) this.canvas.style.display = "none";
  }

  stop() {
    this.active = false;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.hide();
  }

  isActive() {
    return !!(this.active && this.running && this.supported);
  }

  getStreamCanvas() {
    return this.isActive() ? this.canvas : null;
  }

  loop = () => {
    if (!this.active || !this.supported) {
      this.running = false;
      return;
    }
    this.running = true;
    this.raf = requestAnimationFrame(this.loop);
    this.frames++;
    try {
      this.renderFrame();
    } catch (err) {
      console.warn("[FX] render stopped:", err.message);
      this.supported = false;
      this.stop();
    }
  };

  renderFrame() {
    const gl = this.gl;
    if (!gl || !this.config) return;
    const source = this.source && this.source.isConnected ? this.source : this.findSource();
    this.source = source;
    if (!source || source.width < 8 || source.height < 8) {
      this.canvas.style.display = "none";
      return;
    }
    const rect = source.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) {
      this.canvas.style.display = "none";
      return;
    }
    this.canvas.style.display = "block";
    this.canvas.style.left = `${rect.left}px`;
    this.canvas.style.top = `${rect.top}px`;
    this.canvas.style.width = `${rect.width}px`;
    this.canvas.style.height = `${rect.height}px`;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxW = 1920;
    let outW = Math.max(1, Math.round(rect.width * dpr));
    let outH = Math.max(1, Math.round(rect.height * dpr));
    if (outW > maxW) {
      const s = maxW / outW;
      outW = Math.round(outW * s);
      outH = Math.round(outH * s);
    }
    if (this.canvas.width !== outW || this.canvas.height !== outH) {
      this.canvas.width = outW;
      this.canvas.height = outH;
    }

    gl.viewport(0, 0, outW, outH);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

    const g = this.config;
    const modeName = g.shader === "off" ? "off" : g.shader;
    const u = this.uniforms;
    gl.uniform2f(u.uSrc, source.width, source.height);
    gl.uniform2f(u.uOut, outW, outH);
    gl.uniform1f(u.uScan, g.scanlines ?? 0);
    gl.uniform1f(u.uGrid, g.grid ?? 0);
    gl.uniform1f(u.uCurve, g.curvature ?? 0);
    gl.uniform1f(u.uBloom, g.bloom ?? 0);
    gl.uniform1f(u.uVignette, g.vignette ?? 0);
    gl.uniform1f(u.uBright, g.brightness ?? 1);
    gl.uniform1f(u.uContrast, g.contrast ?? 1);
    gl.uniform1f(u.uSat, g.saturation ?? 1);
    gl.uniform1f(u.uWarm, g.warmth ?? 0);
    gl.uniform1f(u.uSharp, g.sharpen ?? 0);
    gl.uniform1f(u.uMode, MODE_CODE[modeName] || 1);
    gl.uniform1f(u.uTime, (performance.now() - this.startTime) / 1000);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

export function createFxOverlay() {
  return new FxOverlay();
}
