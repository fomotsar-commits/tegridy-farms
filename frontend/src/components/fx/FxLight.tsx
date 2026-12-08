import { useEffect, useRef, useState } from 'react';
import { FX_TIER_EVENT, fxPointer, fxStepDown, fxTier, type FxTier } from '../../lib/fx';

/**
 * LIVE LIGHT OVER THE ART. Ribbons of the venue's colours (purple, teal, the weed green, a thread
 * of gold) drift across a page's art, and a soft pool of light follows the pointer, so the art
 * reads as lit rather than printed. Laid over the art with `screen`, under the page's scrim: it
 * only ever adds light to the art, never covers it, and the scrim keeps every word over it as
 * legible as before.
 *
 * full: WebGL, half the screen's pixels, 30 frames a second, paused off screen and in a
 *       hidden tab. A failed context, a lost one or a slow page steps the site down to lite.
 * lite: the same colours as a still CSS field that drifts by transform alone (the compositor's
 *       work, no repaint), for phones and small machines.
 * off:  nothing.
 *
 * `fill` covers its positioned parent (a card's art). `viewport` is for a page's full-height art
 * layer: the light stays on screen while the page scrolls under it.
 */
export function FxLight({
  variant = 'viewport',
  strength = 0.55,
  paused = false,
}: {
  variant?: 'viewport' | 'fill';
  /** 0 to 1: how much light the layer may add. */
  strength?: number;
  /** Holds the light still where the page offers its own Pause (the city's drawing). */
  paused?: boolean;
}) {
  const [mode, setMode] = useState<FxTier>(fxTier);
  useEffect(() => {
    const on = () => setMode(fxTier());
    on();
    window.addEventListener(FX_TIER_EVENT, on);
    return () => window.removeEventListener(FX_TIER_EVENT, on);
  }, []);
  if (mode === 'off') return null;
  const inner =
    mode === 'full' ? (
      <FxLightGl strength={strength} paused={paused} />
    ) : (
      <span className="fx-light-css" style={{ opacity: strength, animationPlayState: paused ? 'paused' : undefined }} />
    );
  return (
    <span aria-hidden="true" data-fx-light={mode} className="fx-light-host">
      {variant === 'viewport' ? <span className="fx-light-pin">{inner}</span> : inner}
    </span>
  );
}

const VERT = `attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}`;

// Domain-warped noise (two warps of five-octave fbm), drawn as its contour lines: thin threads of
// light that flow and fold, brightest where the field is high, with a haze under the brightest.
// Near the pointer the threads light up. highp where the GPU has it: at mediump the hash breaks
// into hard shards on some GPUs. Output is premultiplied, so `screen` over the art only lightens.
const FRAG = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_res;uniform float u_time;uniform vec2 u_pointer;uniform float u_energy;uniform float u_scroll;uniform float u_strength;
float h(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);vec2 u=f*f*(3.-2.*f);
return mix(mix(h(i),h(i+vec2(1.,0.)),u.x),mix(h(i+vec2(0.,1.)),h(i+vec2(1.,1.)),u.x),u.y);}
float fbm(vec2 p){float v=0.,a=.5;mat2 m=mat2(1.6,1.2,-1.2,1.6);for(int i=0;i<5;i++){v+=a*n(p);p=m*p;a*=.5;}return v;}
void main(){
vec2 uv=gl_FragCoord.xy/u_res;float asp=u_res.x/u_res.y;
vec2 p=vec2(uv.x*asp,uv.y+u_scroll*.12)*1.6;float t=u_time*.045;
vec2 q=vec2(fbm(p+vec2(0.,t)),fbm(p+vec2(5.2,1.3-t)));
vec2 r=vec2(fbm(p+3.*q+vec2(1.7,9.2)+t*1.3),fbm(p+3.*q+vec2(8.3,2.8)-t));
float f=fbm(p+2.6*r);
vec2 d=uv-vec2(u_pointer.x,1.-u_pointer.y);d.x*=asp;
float near=exp(-dot(d,d)*18.)*(.35+.65*u_energy);
float lines=pow(1.-abs(sin(f*22.-u_time*.35)),10.);
float rise=smoothstep(.32,.82,f);
float a=lines*(.18+.82*rise)*(.55+1.6*near)+rise*rise*.22+near*.12;
vec3 col=mix(vec3(.66,.42,1.),vec3(.2,.95,.78),smoothstep(.3,.75,q.x));
col=mix(col,vec3(1.,.78,.32),smoothstep(.62,.88,f)*.75);
col=mix(col,vec3(1.,.97,.9),near*.5);
a=clamp(a*u_strength,0.,1.);
gl_FragColor=vec4(col*a,a);}`;

/** Half the CSS pixels, at most 960 across: the field is soft, so the scale does not show. */
const SCALE = 0.5;
const MAX_W = 960;
const FRAME_MS = 1000 / 30;

// A context is given back a beat after its canvas lets go of it, so a setup that runs again on the
// same canvas (React's StrictMode in development, a new strength) takes it back alive instead of
// reaching a lost one and stepping the whole site down.
const releasing = new WeakMap<HTMLCanvasElement, number>();

function FxLightGl({ strength, paused }: { strength: number; paused: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pausedRef = useRef(paused);
  const kickRef = useRef<() => void>(() => {});
  useEffect(() => {
    pausedRef.current = paused;
    if (!paused) kickRef.current();
  }, [paused]);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const pending = releasing.get(canvas);
    if (pending !== undefined) {
      window.clearTimeout(pending);
      releasing.delete(canvas);
    }
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'low-power',
    });
    if (!gl) {
      fxStepDown('lite');
      return;
    }
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type);
      if (!s) return null;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return gl.getShaderParameter(s, gl.COMPILE_STATUS) ? s : null;
    };
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG);
    const prog = gl.createProgram();
    if (!vs || !fs || !prog) {
      fxStepDown('lite');
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      fxStepDown('lite');
      return;
    }
    gl.useProgram(prog);
    // One triangle past the corners covers the screen.
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const u = (name: string) => gl.getUniformLocation(prog, name);
    const uRes = u('u_res');
    const uTime = u('u_time');
    const uPointer = u('u_pointer');
    const uEnergy = u('u_energy');
    const uScroll = u('u_scroll');
    const uStrength = u('u_strength');
    gl.uniform1f(uStrength, strength);

    const resize = () => {
      const w = Math.max(1, Math.min(MAX_W, Math.round(canvas.clientWidth * SCALE)));
      const h = Math.max(1, Math.round(canvas.clientHeight * (w / Math.max(1, canvas.clientWidth))));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
      gl.uniform2f(uRes, w, h);
    };
    resize();
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    let visible = true;
    const io =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver((entries) => {
            visible = entries.some((e) => e.isIntersecting);
            if (visible) kick();
          })
        : null;
    io?.observe(canvas);

    // Eased toward the real pointer, so the pool glides instead of snapping.
    const eased = { x: fxPointer.x, y: fxPointer.y };
    const start = performance.now();
    let raf = 0;
    let last = 0;
    let slow = 0;
    let frames = 0;
    let lost = false;

    const draw = (now: number) => {
      raf = 0;
      if (lost || !visible || document.hidden || pausedRef.current) return;
      raf = requestAnimationFrame(draw);
      const dt = now - last;
      if (dt < FRAME_MS - 2) return;
      // After a four-second grace (the wallet stacks load then), a page that keeps missing
      // frames gives the light back: two seconds of frames over 50 ms step the site to lite.
      if (now - start > 4000 && last > 0) {
        frames += 1;
        if (dt > 50) slow += 1;
        if (frames >= 60) {
          if (slow > 30) {
            fxStepDown('lite');
            return;
          }
          frames = 0;
          slow = 0;
        }
      }
      last = now;
      eased.x += (fxPointer.x - eased.x) * 0.08;
      eased.y += (fxPointer.y - eased.y) * 0.08;
      const energy = Math.max(0, 1 - (now - fxPointer.at) / 2500);
      gl.uniform1f(uTime, (now - start) / 1000);
      gl.uniform2f(uPointer, eased.x, eased.y);
      gl.uniform1f(uEnergy, energy);
      gl.uniform1f(uScroll, window.scrollY / Math.max(1, window.innerHeight));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const kick = () => {
      if (!raf && !lost) raf = requestAnimationFrame(draw);
    };
    kickRef.current = kick;
    const onVisibility = () => {
      if (!document.hidden) kick();
    };
    const onLost = (e: Event) => {
      e.preventDefault();
      lost = true;
      fxStepDown('lite');
    };
    canvas.addEventListener('webglcontextlost', onLost);
    document.addEventListener('visibilitychange', onVisibility);
    kick();

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect();
      io?.disconnect();
      canvas.removeEventListener('webglcontextlost', onLost);
      document.removeEventListener('visibilitychange', onVisibility);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      kickRef.current = () => {};
      // Give the context back: a browser holds only so many, and pages come and go. A beat later,
      // so a setup that runs again on this canvas takes it back instead (releasing, above).
      releasing.set(
        canvas,
        window.setTimeout(() => {
          releasing.delete(canvas);
          gl.getExtension('WEBGL_lose_context')?.loseContext();
        }, 0),
      );
    };
  }, [strength]);
  return <canvas ref={ref} className="fx-light-canvas" />;
}
