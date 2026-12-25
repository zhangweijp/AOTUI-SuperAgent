import { coats, masks } from './coats.js';
// One video per motion, shared across coats. Each measurement uses a full
// luma tile to avoid YUV 4:2:0 chroma bleeding across the ink and whiskers.
//  beauty   alpha     region      (see pack_planes.py)
//  light    coverage  X / FurT
//  Z        Y         visible facial strokes (black on legacy clips)
export const EYE_PALETTES = {
  blue:     ['#1C537C', '#2F7BA8', '#5BA8CA', '#9ED7E8'],
  gold:     ['#9B5416', '#C87B22', '#E6A141', '#FAD47C'],
  emerald:  ['#1E5E35', '#2E8B4D', '#5CC475', '#A6EBB0'],
  amber:    ['#944E10', '#C97B1A', '#EDAB32', '#FFE086'],
  sapphire: ['#1B4B96', '#2C72CA', '#5BA8F2', '#A6D8FF'],
  honey:    ['#6F3A18', '#A4622A', '#D2944B', '#F3CA86'],
  violet:   ['#4E2D8C', '#7A4EC4', '#AC82EB', '#D9C0FF'],
  crimson:  ['#7E1D32', '#B8334D', '#E6627D', '#FFA8BA'],
  aqua:     ['#166876', '#279AA8', '#5CD0D8', '#AAF5F8'],
};

export const EYE_PRESETS = [
  { id: 'odd_blue_gold',    left: 'blue',     right: 'gold' },
  { id: 'emerald',          left: 'emerald',  right: 'emerald' },
  { id: 'amber',            left: 'amber',    right: 'amber' },
  { id: 'sapphire',         left: 'sapphire', right: 'sapphire' },
  { id: 'honey',            left: 'honey',    right: 'honey' },
  { id: 'violet',           left: 'violet',   right: 'violet' },
  { id: 'crimson',          left: 'crimson',  right: 'crimson' },
  { id: 'aqua',             left: 'aqua',     right: 'aqua' },
  { id: 'odd_green_violet', left: 'emerald',  right: 'violet' },
  { id: 'odd_aqua_amber',   left: 'aqua',     right: 'amber' },
];

export const HAT_COLOR_RAMPS = {
  navy:     { ramp: ['#243254', '#42598C', '#6C88C2'], swatch: '#42598C' },
  cream:    { ramp: ['#B2A492', '#E2D6C2', '#FCF6EA'], swatch: '#E2D6C2' },
  charcoal: { ramp: ['#2A2E3A', '#50586A', '#7A849A'], swatch: '#50586A' },
  crimson:  { ramp: ['#6E1C2A', '#B83246', '#E66074'], swatch: '#B83246' },
  sage:     { ramp: ['#345A4A', '#5D9276', '#8EC2A6'], swatch: '#5D9276' },
  indigo:   { ramp: ['#2E4276', '#4E6DB2', '#84A4E0'], swatch: '#4E6DB2' },
  caramel:  { ramp: ['#6E4226', '#B87A48', '#E4AE78'], swatch: '#B87A48' },
  plum:     { ramp: ['#4A2C5E', '#845A9C', '#B88CD2'], swatch: '#845A9C' },
  sakura:   { ramp: ['#9E4E6E', '#DF92AE', '#FBCAD8'], swatch: '#DF92AE' },
  teal:     { ramp: ['#1E4C56', '#3A8C98', '#72C4CE'], swatch: '#3A8C98' },
};

// Catalog order for the review. Pattern zero keeps the white plate untouched.
export const BREED_CONFIGS = coats;

function hexToLinear(hex) {
  const h = hex.replace('#', '');
  const out = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const v = parseInt(h.slice(i * 2, i * 2 + 2), 16) / 255;
    out[i] = v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92;
  }
  return out;
}

function hexToSrgb(hex) {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16) / 255,
    parseInt(h.slice(2, 4), 16) / 255,
    parseInt(h.slice(4, 6), 16) / 255,
  ];
}

const VERT_SRC = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0), vec2(1.0, -1.0), vec2(-1.0, 1.0), vec2(1.0, 1.0)
);
uniform vec4 uCrop; // (x0, y0, size, 0) in [0..1]
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vec2 uv = vec2(p.x * 0.5 + 0.5, 0.5 - p.y * 0.5);
  vUv = uCrop.xy + uv * uCrop.z;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAG_QUAD_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uQuadTex;
uniform int uMode; // 0 = Luma planes (3 x 3 tiles), 1 = Dual Packed Alpha (384x768)
uniform int uPatternMode; // 0 = white/pass-through, 1 = tabby, 2 = bicolor_eight, 3 = solid, 4 = siamese, 5 = ragdoll_v, 6 = calico, 7 = shaded, 8 = tuxedo
uniform int uRecolorEyes; // 0 = keep base odd_blue_gold, 1 = recolor eyes
uniform int uMask;
uniform vec3 uAccentL;
uniform vec3 uAccentS;
uniform vec3 uBaseL;
uniform vec3 uBaseS;
uniform vec3 uStripeL;
uniform vec3 uStripeS;
uniform vec3 uWhiteL;
uniform vec3 uWhiteS;
uniform vec3 uFurInk;
uniform vec4 uFaceInk;
uniform int uInkSide;
uniform vec3 uBlush;
uniform float uBlushStrength;
uniform vec3 uEyeL0;
uniform vec3 uEyeL1;
uniform vec3 uEyeL2;
uniform vec3 uEyeL3;
uniform vec3 uEyeR0;
uniform vec3 uEyeR1;
uniform vec3 uEyeR2;
uniform vec3 uEyeR3;

float sstep(float e0, float e1, float x) {
  if (abs(e1 - e0) < 1e-5) return x >= e1 ? 1.0 : 0.0;
  float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

vec3 srgbToLin(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(2.2));
}

vec3 linToSrgb(vec3 c) {
  return pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));
}

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 evalIrisRamp(float t, vec3 c0, vec3 c1, vec3 c2, vec3 c3) {
  float x = clamp(t, 0.0, 1.0);
  if (x < 0.34) return mix(c0, c1, sstep(0.0, 0.34, x));
  if (x < 0.72) return mix(c1, c2, sstep(0.34, 0.72, x));
  return mix(c2, c3, sstep(0.72, 1.0, x));
}

${masks}
void pigments(vec3 w, out vec3 lit, out vec3 dark) {
  lit = mix(mix(mix(uBaseL,uStripeL,w.x),uWhiteL,w.y),uAccentL,w.z);
  dark = mix(mix(mix(uBaseS,uStripeS,w.x),uWhiteS,w.y),uAccentS,w.z);
}

void evalHeadBreed(vec3 pos, out vec3 outL, out vec3 outS) {
  pigments(headMix(pos),outL,outS);
}

void evalLimbBreed(float t, float side, bool isTail, out vec3 outL, out vec3 outS) {
  pigments(limbMix(t,side,isTail),outL,outS);
}

float plane(vec2 origin, int x, int y) {
  return texture(uQuadTex, origin + vec2(float(x),float(y)) / 3.0).g;
}

vec4 restSample(vec2 tile) {
  return vec4(plane(tile,2,1), plane(tile,0,2), plane(tile,1,2), plane(tile,1,1));
}

vec3 restPosition(vec2 tile, vec2 texel) {
  vec4 centre = restSample(tile);
  vec4 sum = 3. * centre;
  for (int i=0; i<4; ++i) {
    vec2 offset = vec2(i < 2 ? -1. : 1., i%2 == 0 ? -1. : 1.)*.83;
    vec4 q = restSample(tile + offset*texel);
    // Suppress neighbours on the other side of a silhouette/overlap.
    float distance = length(q.xyz*centre.w-centre.xyz*q.w);
    sum += q*(1.-sstep(.025,.098,distance));
  }
  return clamp(sum.xyz/max(sum.w, .03), 0., 1.);
}

void main() {
  if (vUv.x < 0.0 || vUv.x > 1.0 || vUv.y < 0.0 || vUv.y > 1.0) {
    fragColor = vec4(0.0);
    return;
  }
  if (uMode == 1) {
    // Dual packed (384x768): Top=premul RGB, Bottom=Straight Alpha
    vec2 uvTop = vec2(vUv.x, clamp(vUv.y * 0.5, 0.001, 0.499));
    vec2 uvBot = vec2(vUv.x, clamp(0.5 + vUv.y * 0.5, 0.501, 0.999));
    float alpha = texture(uQuadTex, uvBot).r;
    if (alpha < 0.005) discard;
    vec3 premul = texture(uQuadTex, uvTop).rgb;
    fragColor = vec4(premul, alpha);
    return;
  }

  vec2 pixel = 0.5 / vec2(textureSize(uQuadTex, 0));
  vec2 tile = clamp(vUv / 3.0, pixel, 1.0/3.0 - pixel);
  vec3 premul = texture(uQuadTex, tile).rgb;
  float alpha = plane(tile, 1, 0);
  if (alpha < 0.01) discard;
  vec3 beauty = clamp(premul / alpha, 0.0, 1.0);
  vec3 outCol = beauty;

  if (uPatternMode != 0 || uRecolorEyes != 0) {
    float coverage = plane(tile, 1, 1);
    float safeCov = max(coverage, 0.03);
    float cov = clamp(coverage / alpha, 0.0, 1.0);
    float r = plane(tile, 2, 0) / safeCov;
    float cel = clamp(plane(tile, 0, 1) / safeCov, 0.0, 1.0);

    float bLum = luma(beauty);


    // 1. Fur recolor (regions: 0.20 = head/ear/neck, 0.40 = limb/hand, 0.60 = tail)
    if (uPatternMode != 0 && cov > 0.04 && r > 0.11 && r < 0.69) {
      vec3 aovUv = restPosition(tile, pixel*2.);
      // The inner ear, nose and ink have separate coverage in Cycles.
      vec3 cL = uBaseL;
      vec3 cS = uBaseS;
      if (r < 0.30) {
        vec3 pos = vec3((aovUv.r - 0.5) * 160.0, aovUv.b * 170.0 - 90.0, aovUv.g * 170.0 + 750.0);
        evalHeadBreed(pos, cL, cS);
        if (uBlushStrength > 0.001) {
            float dx = (abs(pos.x) - 43.0) / 16.0;
            float dz = (pos.z - 811.0) / 11.5;
            float dy = max(0.0, (pos.y + 42.0) / 28.0);
            float b = exp(-(dx * dx + dz * dz)) * max(0.0, 1.0 - dy) * uBlushStrength;
            cL = mix(cL, uBlush, b);
            cS = mix(cS, uBlush, b * 0.6);
        }
      } else if (r < 0.50) {
        evalLimbBreed(aovUv.r, aovUv.g*2.-1., false, cL, cS);
      } else {
        evalLimbBreed(aovUv.r, aovUv.g*2.-1., true, cL, cS);
      }

      // Preserve the uncovered fraction of an antialiased line. Replacing the
      // whole sample here fades thin brows, smiles and the eyelid next to an iris.
      vec3 ref = mix(vec3(.86,.78,.78), vec3(.99,.925,.87), cel);
      vec3 lit = mix(cS,cL,cel);
      // IEC sRGB on new coats, especially in deep blue shadows.
      vec3 coat = uMask == 0 ? linToSrgb(lit) :
        mix(1.055*pow(max(lit,vec3(0.)),vec3(1./2.4))-.055,12.92*lit,lessThanEqual(lit,vec3(.0031308)));
      vec3 pigment = coat * clamp(beauty/ref,.84,1.06);
      vec3 edge = max(vec3(0.), beauty - cov*ref) + cov*coat;
      vec3 dyed = mix(edge, pigment, sstep(.74,.985,cov));
      // Some tapered cheek strokes are painted into the fur material itself.
      float ink = cov * (1. - sstep(.22,.72,bLum));
      outCol = clamp(mix(dyed,linToSrgb(uFurInk),ink),0.,1.);
    }

    // 2. Independent Left / Right Iris recolor (regions: 0.80 = Left/Blue, 0.90 = Right/Gold)
    if (uRecolorEyes != 0 && cov > 0.08 && r > 0.72) {
      float mx = max(beauty.r, max(beauty.g, beauty.b));
      float mn = min(beauty.r, min(beauty.g, beauty.b));
      float sat = (mx - mn) / max(mx, 0.001);
      float isIrisPixel = sstep(0.10, 0.23, sat) * sstep(0.22, 0.35, bLum);
      float isGlint = sstep(0.91, 0.97, bLum) * (1.0 - sstep(0.02, 0.14, sat));
      float irisW = clamp(cov, 0.0, 1.0) * isIrisPixel * (1.0 - isGlint);
      vec3 irisLin = (r < 0.855)
        ? evalIrisRamp(cel, uEyeL0, uEyeL1, uEyeL2, uEyeL3)
        : evalIrisRamp(cel, uEyeR0, uEyeR1, uEyeR2, uEyeR3);
      outCol = mix(outCol, linToSrgb(irisLin), irisW);
    }
  }

  // Only the visible ink ribbons are in this pass. Keep the iris, catchlights,
  // whiskers, ear tips and the coat itself out of the contrast adjustment.
  if (uFaceInk.a > 0.) {
    float stroke = plane(tile, 2, 2);
    if (stroke > .025) {
      // Keep a dark inner rim against the light of an open eye. The iris
      // region disappears in a blink, leaving a continuous warm stroke.
      vec2 dx = vec2(pixel.x * 3., 0.);
      vec2 dy = vec2(0., pixel.y * 3.);
      float eye = max(max(plane(tile + dx, 2, 0), plane(tile - dx, 2, 0)),
                      max(plane(tile + dy, 2, 0), plane(tile - dy, 2, 0)));
      vec3 line = mix(uFaceInk.rgb, linToSrgb(uFurInk), smoothstep(.24, .80, eye));
      float weight = smoothstep(.025, .12, stroke) * pow(stroke, .80);
      if (uInkSide != 0) {
        // Where a ribbon occludes the head, use nearby covered fur to
        // identify its side. Iris UVs are empty, so exclude the iris mask.
        float x = 0., z = 0., total = 0.;
        for (int k=0;k<4;k++) {
          vec2 q = tile + (k<2 ? dx : dy)*(k%2==0 ? -1.5 : 1.5);
          float cov = plane(q,1,1);
          float head = cov > .16 && plane(q,2,0) < .29*cov ? 1. : 0.;
          total += cov*head;
          x += plane(q,2,1)*head;
          z += plane(q,0,2)*head;
        }
        weight *= uInkSide == 1 ? sstep(.54,.62,x/max(total,.05))
                : uInkSide == 3 ? sstep(.05,.25,total)*sstep(.36,.30,z/max(total,.05))
                : sstep(.34,.4,z/max(total,.05));
      }
      outCol = mix(outCol, line, uFaceInk.a * weight);
    }
  }

  // Output premultiplied RGBA (matches WebGL premultipliedAlpha: true canvas)
  fragColor = vec4(outCol * alpha, alpha);
}
`;

const FRAG_ACC_SRC = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uAccTex;
uniform vec2 uRefCenter;
uniform vec2 uCurCenter;
uniform float uScale;
uniform float uCosR;
uniform float uSinR;
uniform int uTintBeret;
uniform vec3 uHatLo;
uniform vec3 uHatMid;
uniform vec3 uHatHi;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main() {
  // Inverse rigid-similarity transform from current frame UV to reference sprite UV
  vec2 d = vUv - uCurCenter;
  vec2 rotD = vec2(d.x * uCosR + d.y * uSinR, -d.x * uSinR + d.y * uCosR);
  vec2 srcUv = uRefCenter + rotD / max(uScale, 0.05);
  if (srcUv.x < 0.0 || srcUv.x > 1.0 || srcUv.y < 0.0 || srcUv.y > 1.0) discard;

  vec4 s = texture(uAccTex, srcUv);
  if (s.a < 0.01) discard;
  vec3 col = s.rgb;

  if (uTintBeret == 1) {
    // Remap neutral grayscale beret shading (dark ink < 0.25 preserved, wool 0.35..0.98 -> lo..mid..hi)
    float l = luma(col);
    vec3 inkCol = uHatLo * 0.38;
    vec3 wool = (l < 0.68)
      ? mix(uHatLo, uHatMid, clamp((l - 0.32) / 0.36, 0.0, 1.0))
      : mix(uHatMid, uHatHi, clamp((l - 0.68) / 0.30, 0.0, 1.0));
    float inkW = 1.0 - smoothstep(0.18, 0.32, l);
    col = mix(wool, inkCol, inkW);
  }

  fragColor = vec4(col * s.a, s.a);
}
`;

function compileShader(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    throw new Error('Shader error: ' + gl.getShaderInfoLog(sh));
  }
  return sh;
}

function createProgram(gl, vSrc, fSrc) {
  const prog = gl.createProgram();
  gl.attachShader(prog, compileShader(gl, gl.VERTEX_SHADER, vSrc));
  gl.attachShader(prog, compileShader(gl, gl.FRAGMENT_SHADER, fSrc));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error('Program link error: ' + gl.getProgramInfoLog(prog));
  }
  return prog;
}

export class AtelierWebGL2Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      powerPreference: 'default',
    });
    if (!gl) throw new Error('WebGL2 unavailable');
    this.gl = gl;
    this.quadProg = createProgram(gl, VERT_SRC, FRAG_QUAD_SRC);
    this.accProg = createProgram(gl, VERT_SRC, FRAG_ACC_SRC);
    this.vao = gl.createVertexArray();

    this.videoTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    this.accTextures = new Map();
    this.uQuad = this._cacheUniforms(this.quadProg, [
      'uCrop', 'uQuadTex', 'uMode', 'uPatternMode', 'uRecolorEyes',
      'uMask', 'uAccentL', 'uAccentS', 'uBaseL', 'uBaseS', 'uStripeL', 'uStripeS', 'uWhiteL', 'uWhiteS',
      'uFurInk', 'uFaceInk', 'uInkSide', 'uBlush', 'uBlushStrength',
      'uEyeL0', 'uEyeL1', 'uEyeL2', 'uEyeL3',
      'uEyeR0', 'uEyeR1', 'uEyeR2', 'uEyeR3',
    ]);
    this.uAcc = this._cacheUniforms(this.accProg, [
      'uCrop', 'uAccTex', 'uRefCenter', 'uCurCenter', 'uScale', 'uCosR', 'uSinR',
      'uTintBeret', 'uHatLo', 'uHatMid', 'uHatHi',
    ]);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  _cacheUniforms(prog, names) {
    const out = {};
    for (const n of names) out[n] = this.gl.getUniformLocation(prog, n);
    return out;
  }

  uploadVideoFrame(video) {
    if (!video || video.readyState < 2) return false;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    return true;
  }

  setAccessoryImage(key, img) {
    const gl = this.gl;
    let tex = this.accTextures.get(key);
    if (!tex) {
      tex = gl.createTexture();
      this.accTextures.set(key, tex);
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  renderFrame(opts) {
    const {
      video,
      mode = 0, // 0 = Luma planes, 1 = Dual-Packed
      breedId = 'white_odd_eye',
      eyeLeft = 'blue',
      eyeRight = 'gold',
      crop = [0, 0, 1],
      hat = 'none',
      hatColor = 'crimson',
      glasses = 'none',
      pose = null,
      anchors = null,
      poseTag = 'stand_neutral',
      skipUpload = false,
      skipClear = false,
    } = opts;

    const gl = this.gl;
    if (!skipUpload) {
      if (!this.uploadVideoFrame(video)) return;
    }

    if (!skipClear) {
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindVertexArray(this.vao);

    // 1. Base + AOV Breed/Eye pass
    const breed = BREED_CONFIGS.find((b) => b.id === breedId) || BREED_CONFIGS[0];
    const recolorEyes = !(eyeLeft === 'blue' && eyeRight === 'gold');
    const palL = (EYE_PALETTES[eyeLeft] || EYE_PALETTES.blue).map(hexToLinear);
    const palR = (EYE_PALETTES[eyeRight] || EYE_PALETTES.gold).map(hexToLinear);

    gl.useProgram(this.quadProg);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.uniform1i(this.uQuad.uQuadTex, 0);
    gl.uniform4f(this.uQuad.uCrop, crop[0], crop[1], crop[2], 0);
    gl.uniform1i(this.uQuad.uMode, mode);
    gl.uniform1i(this.uQuad.uPatternMode, breed.pattern);
    gl.uniform1i(this.uQuad.uRecolorEyes, recolorEyes ? 1 : 0);

    gl.uniform1i(this.uQuad.uMask, breed.maskIndex || 0);
    if (breed.accent) {
      gl.uniform3fv(this.uQuad.uAccentL, hexToLinear(breed.accent[0]));
      gl.uniform3fv(this.uQuad.uAccentS, hexToLinear(breed.accent[1]));
    }
    gl.uniform3fv(this.uQuad.uBaseL, hexToLinear(breed.base[0]));
    gl.uniform3fv(this.uQuad.uBaseS, hexToLinear(breed.base[1]));
    gl.uniform3fv(this.uQuad.uStripeL, hexToLinear(breed.stripe[0]));
    gl.uniform3fv(this.uQuad.uStripeS, hexToLinear(breed.stripe[1]));
    gl.uniform3fv(this.uQuad.uWhiteL, hexToLinear(breed.white[0]));
    gl.uniform3fv(this.uQuad.uWhiteS, hexToLinear(breed.white[1]));
    gl.uniform3fv(this.uQuad.uFurInk, hexToLinear(breed.furInk));
    gl.uniform1i(this.uQuad.uInkSide, breed.inkSide || 0);
    if (breed.faceInk) gl.uniform4f(this.uQuad.uFaceInk, ...hexToSrgb(breed.faceInk), .85);
    else gl.uniform4f(this.uQuad.uFaceInk, 0, 0, 0, 0);
    gl.uniform3fv(this.uQuad.uBlush, hexToLinear(breed.blush));
    gl.uniform1f(this.uQuad.uBlushStrength, breed.blushStrength);

    gl.uniform3fv(this.uQuad.uEyeL0, palL[0]);
    gl.uniform3fv(this.uQuad.uEyeL1, palL[1]);
    gl.uniform3fv(this.uQuad.uEyeL2, palL[2]);
    gl.uniform3fv(this.uQuad.uEyeL3, palL[3]);
    gl.uniform3fv(this.uQuad.uEyeR0, palR[0]);
    gl.uniform3fv(this.uQuad.uEyeR1, palR[1]);
    gl.uniform3fv(this.uQuad.uEyeR2, palR[2]);
    gl.uniform3fv(this.uQuad.uEyeR3, palR[3]);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 2. Accessory overlays tracked via per-frame 3D head pose!
    if (pose && anchors && anchors[poseTag]) {
      const ref = anchors[poseTag];
      const scale = pose.h / Math.max(ref.h, 0.001);
      const rad = ((pose.roll - ref.roll) * Math.PI) / 180;
      const cosR = Math.cos(rad);
      const sinR = Math.sin(rad);

      const drawAcc = (texKey, tintBeret) => {
        const tex = this.accTextures.get(texKey);
        if (!tex) return;
        gl.useProgram(this.accProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(this.uAcc.uAccTex, 0);
        gl.uniform4f(this.uAcc.uCrop, crop[0], crop[1], crop[2], 0);
        gl.uniform2f(this.uAcc.uRefCenter, ref.c[0], ref.c[1]);
        let [cx,cy] = pose.c;
        if (!tintBeret) {
          // The lens plane sits 75.5 units in front of the 132-unit
          // tracking axis. Project its displacement under pitch and yaw.
          const rad = Math.PI/180;
          const depth = pose.h * (75.5 / 132);
          const dx = depth*(Math.sin(pose.yaw*rad)-Math.sin(ref.yaw*rad));
          const dy = depth*(Math.sin(pose.pitch*rad)-Math.sin(ref.pitch*rad));
          cx += cosR*dx - sinR*dy;
          cy += sinR*dx + cosR*dy;
        }
        gl.uniform2f(this.uAcc.uCurCenter, cx, cy);
        gl.uniform1f(this.uAcc.uScale, scale);
        gl.uniform1f(this.uAcc.uCosR, cosR);
        gl.uniform1f(this.uAcc.uSinR, sinR);
        gl.uniform1i(this.uAcc.uTintBeret, tintBeret ? 1 : 0);
        if (tintBeret) {
          const r = (HAT_COLOR_RAMPS[hatColor] || HAT_COLOR_RAMPS.crimson).ramp;
          gl.uniform3fv(this.uAcc.uHatLo, hexToSrgb(r[0]));
          gl.uniform3fv(this.uAcc.uHatMid, hexToSrgb(r[1]));
          gl.uniform3fv(this.uAcc.uHatHi, hexToSrgb(r[2]));
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };

      if (hat === 'beret') drawAcc(`beret_${poseTag}`, true);
      if (glasses === 'gold_round') drawAcc(`gold_round_${poseTag}`, false);
    }
  }
}
