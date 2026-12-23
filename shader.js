// =========================
//  RAIN SHADER BACKGROUND
//  WebGL2 port of the Shadertoy falling-rain simulation. Needs no extensions.
//
//  Every pixel is a cell holding at most one particle. A particle has an
//  intensity R, a direction GB and leaves a trail A. One frame is:
//    1. "move" draw:   every cell except those a particle is entering
//    2. "arrive" draw: only the cells a particle is entering (depth-tested, so
//                      the costly wind noise runs there and nowhere else)
//    3. display pass:  colorizes the result to the screen
//
//  The canvas lies on top of the clock. On the dial it only draws inside the
//  hour hand, the minute hand and the numbers, so the rain shows through them.
//
//  State is 12 bytes per cell, packed without losing a bit:
//    particles  RG32UI  x = R bits | dir << 30
//                       y = A bits | (dir >> 2) << 30 | flag << 31
//                       (R and A are below 1, so their top two bits are free)
//    direction  R32UI   smaller component of the unit vector GB, plus a small
//                       correction for rebuilding the larger one
//
//  The simulation is chaotic: a change in the last bit of any float grows into
//  different rain. Harmless-looking edits to the GLSL math can do that.
// =========================

(function () {
  "use strict";

  // The dial radius (50) stepped down by a power of the golden ratio, as a GLSL
  // number. The hands' sizes in style.css are on the same ladder.
  const golden = (power) => (50 / Math.pow((1 + Math.sqrt(5)) / 2, power)).toFixed(4);

  // Fullscreen triangle at a fixed clip-space depth.
  const vertSrc = (z) => `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, ${z}, 1.0);
}`;

  const HEAD_SRC = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
`;

  // Shared helpers (Shadertoy "Common" tab) — must precede their use in GLSL.
  const COMMON_SRC = `
float randFloat(float n)
{
  return fract(sin(n*64.19)*4200.82);
}
vec2 randVec2(vec2 n)
{
  return vec2(randFloat(n.x*12.95+n.y*43.72),randFloat(n.x*16.21+n.y*90.23));
}

float worley(vec2 n, float s)
{
    float dist = 2.0;
    for(int x=-1;x<=1;x++)
    {
        for(int y=-1;y<=1;y++)
        {
            vec2 p = floor(n/s)+vec2(x,y);
            float d = length(randVec2(p)+vec2(x,y)-fract(n/s));
            if (d < dist)
            {
                dist = d;
            }
        }
    }
    return dist;
}`;

  // Directions are coded 0..7 in this order:
  //   5 6 7
  //   3 . 4
  //   0 1 2
  const SIM_SRC = `${HEAD_SRC}
uniform usampler2D uParticles;
uniform usampler2D uDirection;
uniform vec2 iResolution;
uniform float iTime;
uniform float iTimeDelta;
uniform int iFrame;

layout(location=0) out uvec2 outParticles;
layout(location=1) out uint outDirection;
${COMMON_SRC}

const float GRAVITY = 10.0;
const vec2 GRAVITY_DIRS[3] = vec2[3](vec2(-1.0,-1.0), vec2(0.0,-1.0), vec2(1.0,-1.0));
const float DECAY = 0.00015;
const float TRAIL_FADE = 0.996;
const float WIND_MIN = 0.3;
const float WIND_MAX = 1.0;
const float WIND_CHANGE = 1.0;

const uint VALUE_BITS = 0x3fffffffu;

uint cellDir(uvec2 s) { return ((s.y>>28)&4u)|(s.x>>30); }
uint dirCode(vec2 d) { int k = int(d.x)+1+3*(int(d.y)+1); return uint(k>4 ? k-1 : k); }

// Offset for a one-bit direction mask; (0,0) for an empty mask.
vec2 maskDir(uint b)
{
    return vec2(float((b&0x94u)!=0u)-float((b&0x29u)!=0u), float((b&0xE0u)!=0u)-float((b&0x07u)!=0u));
}

// ----- Direction packing -----
// Larger component of a unit vector from the bits of the smaller, within 3 ulp.
float major(uint minorBits) { float m = uintBitsToFloat(minorBits); return sqrt(1.0-m*m); }

uint packDir(vec2 gb, vec2 d, out uint flag)
{
    vec2 g = abs(gb);
    bool xMinor = g.x <= g.y;
    float mn = xMinor ? gb.x : gb.y;
    float mj = xMinor ? g.y : g.x;
    uint b = floatBitsToUint(mn);
    uint mb = b&0x7fffffffu;
    flag = 0u;
    int ulps = clamp(floatBitsToInt(mj)-floatBitsToInt(major(mb)), -4, 3)+4;
    if (d.x != 0.0 && d.y != 0.0)
    {
        // Diagonal: the signs are known and the smaller part is in [0.5, 0.71].
        // Stuck particles carry an unnormalized (+-1,-1), marked by the flag.
        if (g.x == 1.0 && g.y == 1.0) { flag = 1u; return 0u; }
        return (mb&0x7fffffu)|(uint(ulps)<<23)|(xMinor ? 1u<<26 : 0u);
    }
    uint e = mb>>23;
    // Smaller part >= 2^-30: its exponent and the correction share 8 bits.
    if (e >= 97u) { flag = 1u; return (b&0x807fffffu)|(((e-97u)*8u+uint(ulps))<<23); }
    // Below that the larger part is exactly +-1.
    return b;
}

vec2 unpackDir(uint z, uint flag, vec2 d)
{
    if (d.x != 0.0 && d.y != 0.0)
    {
        if (flag != 0u) return d;
        uint mb = (z&0x7fffffu)|(126u<<23);
        float M = intBitsToFloat(floatBitsToInt(major(mb))+int((z>>23)&7u)-4);
        float m = uintBitsToFloat(mb);
        return (z&(1u<<26)) != 0u ? vec2(d.x*m, d.y*M) : vec2(d.x*M, d.y*m);
    }
    uint b = z;
    int ulps = 0;
    if (flag != 0u)
    {
        uint c = (z>>23)&0xffu;
        b = (z&0x807fffffu)|((c>>3)+97u)<<23;
        ulps = int(c&7u)-4;
    }
    float M = intBitsToFloat(floatBitsToInt(major(b&0x7fffffffu))+ulps);
    float m = uintBitsToFloat(b);
    return d.x == 0.0 ? vec2(m, d.y*M) : vec2(d.x*M, m);
}

// ----- Collisions -----
uint heading(uvec2 s, uint k) { return ((s.x&VALUE_BITS)!=0u && cellDir(s)==k) ? 1u<<k : 0u; }
#define NEIGHBOR(X,Y,K) heading(textureOffset(uParticles, uv, ivec2(X,Y)).xy, K)

// One-bit mask of the direction from which a particle may enter the cell at uv,
// or 0. If several compete, only this frame's direction is let in.
uint winner(vec2 uv)
{
    uint S = NEIGHBOR(-1,-1,7u)|NEIGHBOR(0,-1,6u)|NEIGHBOR(1,-1,5u)|NEIGHBOR(-1,0,4u)|NEIGHBOR(1,0,3u)|NEIGHBOR(-1,1,2u)|NEIGHBOR(0,1,1u)|NEIGHBOR(1,1,0u);
    return (S&(S-1u)) == 0u ? S : (S&(1u<<uint(iFrame%8)));
}

// Gravity, decay and trail fade, then store the cell.
void finish(vec2 fragCoord, float r, float a, vec2 gb, bool stuck)
{
    if (stuck && fragCoord.y > 2.0)
    {
        gb = GRAVITY_DIRS[(int(fragCoord.x*4.0)+iFrame) % 3];
    }
    else
    {
        gb = normalize(mix(gb, vec2(0.0, -1.0), GRAVITY*iTimeDelta));
    }
    if (gb == vec2(0.0))
    {
        gb = vec2(0.0, -1.0);
    }

    r = max(0.0, r-DECAY);
    a = max(a*TRAIL_FADE, r);

    if (r > 0.0)
    {
        vec2 d = round(gb);
        uint flag;
        uint c = dirCode(d);
        outDirection = packDir(gb, d, flag);
        outParticles = uvec2(floatBitsToUint(r)|c<<30, floatBitsToUint(a)|(c&4u)<<28|flag<<31);
    }
    else
    {
        outDirection = 0u;
        outParticles = uvec2(0u, floatBitsToUint(a));
    }
}
`;

  // Draw 1: everything except cells that receive a particle.
  const MOVE_SRC = `${SIM_SRC}
void main()
{
    vec2 fragCoord = gl_FragCoord.xy;
    ivec2 P = ivec2(fragCoord);
    uvec2 cell = texelFetch(uParticles, P, 0).xy;
    float r = uintBitsToFloat(cell.x&VALUE_BITS);
    float a = uintBitsToFloat(cell.y&VALUE_BITS);

    // One lookup serves both cases: an empty cell asks who may enter it, an
    // occupied cell asks who may enter the cell it is heading for.
    uint me = r > 0.0 ? 1u<<cellDir(cell) : 0u;
    vec2 d = maskDir(me);
    vec2 uv = (fragCoord+d)/iResolution;
    uint W = winner(uv);

    bool top = fragCoord.y > iResolution.y-1.0;
    if (me == 0u && W != 0u && !top) discard; // left to the arrive draw

    vec2 gb = vec2(0.0, -1.0);
    bool stuck = false;
    if (me != 0u)
    {
        if (W == me)
        {
            if ((texture(uParticles, uv).x&VALUE_BITS) == 0u) r = 0.0; // moved on
            else stuck = true;
        }
        if (r > 0.0 && !(stuck && fragCoord.y > 2.0)) gb = unpackDir(texelFetch(uDirection, P, 0).x, cell.y>>31, d);
    }

    // New rain spawns along the top row.
    if (top)
    {
        float time = fract(iTime*42.0);
        float val = randFloat(time+fragCoord.x*0.00837+fragCoord.y*0.0004232);
        float wave = 0.5*sin(iTime*0.5)+0.5;
        val = clamp((pow(val, 2.0)-(0.4+0.5*wave))*(2.0-wave), 0.0, 1.0)*val;
        r = val;
        gb = vec2(0.0, -1.0);
    }

    finish(fragCoord, r, a, gb, stuck);
}`;

  // worley() with its hashes read from table i instead of computed. Keep the
  // length() / if (d < dist) form: min() or sqrt(min()) changes the last bit.
  const tableWorley = (i) => `
uniform usampler2D uHash${i};
uniform ivec2 uHashBase${i};
float worley${i}(vec2 n, float s)
{
    float dist = 2.0;
    vec2 f = fract(n/s);
    ivec2 c = (ivec2(floor(n/s))-uHashBase${i})*3+1;
    for(int x=-1;x<=1;x++)
    {
        for(int y=-1;y<=1;y++)
        {
            float d = length(uintBitsToFloat(texelFetch(uHash${i}, c+ivec2(x,y), 0).xy)+(vec2(x,y)-f));
            if (d < dist)
            {
                dist = d;
            }
        }
    }
    return dist;
}`;
  const directWorley = (i) => `\n#define worley${i} worley`;

  // Draw 2: cells that receive a particle, which is where wind is applied.
  const arriveSrc = (worleySrc) => `${SIM_SRC}${[0, 1, 2, 3].map(worleySrc).join("")}
void main()
{
    vec2 fragCoord = gl_FragCoord.xy;
    ivec2 P = ivec2(fragCoord);
    vec2 d = maskDir(winner(fragCoord/iResolution));
    ivec2 Q = clamp(P-ivec2(d), ivec2(0), ivec2(iResolution)-1);
    uvec2 source = texelFetch(uParticles, Q, 0).xy;
    float r = uintBitsToFloat(source.x&VALUE_BITS);
    float a = uintBitsToFloat(texelFetch(uParticles, P, 0).y&VALUE_BITS);
    vec2 gb = unpackDir(texelFetch(uDirection, Q, 0).x, source.y>>31, d);

    float noise = (1.0-worley0(fragCoord*0.25+vec2(40.42*iTime,-20.0*iTime), 64.0)+0.15);
    noise = 10.0*worley1(fragCoord*0.1+vec2(923.324-2.2*iTime,10.234+10.42*iTime), 8.0-noise*0.08);
    gb += mix(WIND_MIN, WIND_MAX, 0.5*sin(iTime*WIND_CHANGE)+0.5)*vec2(2.0*(worley2(fragCoord*0.02*(1.0+0.2*noise)+vec2(90.1921,403.32), 4.0+noise*0.02)-0.25), 2.0*(worley3(fragCoord*0.02+vec2(90.1921,4.2182), 4.0+0.02*noise)-0.5));

    finish(fragCoord, r, a, gb, false);
}`;

  // Fills a hash table: the hash of cell c+(x,y) goes to texel 3*(c-base)+(x,y)+1.
  // Each cell is stored once per loop offset, using the same loop as worley(),
  // because compilers fold (x,y) into the hash and round each case differently.
  const HASH_SRC = `${HEAD_SRC}${COMMON_SRC}
uniform ivec2 uBase;
uniform float uOne; // always 1, but keeps the compiler from simplifying n/uOne
out uvec2 outHash;
void main()
{
    ivec2 g = ivec2(gl_FragCoord.xy);
    ivec2 e = g%3-1;
    vec2 n = vec2(g/3+uBase)+0.5;
    vec2 v = vec2(0.0);
    for(int x=-1;x<=1;x++)
    {
        for(int y=-1;y<=1;y++)
        {
            vec2 p = floor(n/uOne)+vec2(x,y);
            vec2 r = randVec2(p);
            if (e == ivec2(x,y)) v = r;
        }
    }
    outHash = floatBitsToUint(v);
}`;

  const DISPLAY_SRC = `${HEAD_SRC}
uniform usampler2D uParticles;
uniform sampler2D uNumbers; // shapes of the numbers, over the dial's square
uniform vec2 iResolution;
uniform float iTime;
uniform vec2 uPage;         // size of the canvas on the page, in CSS pixels
uniform vec3 uDial;         // center and radius on the page
uniform vec2 uHands[3];     // directions of the hour, minute and second hand
uniform float uOpen;        // 0 keeps the rain out of the hands and numbers
uniform vec3 uWisp;         // direction of the number to leave out, and how much

out vec4 fragColor;

// The dial is measured in cqi, as in style.css: its radius is 50.
const float HAND_POINT = ${golden(4.5)};
const float HEAD = ${golden(5.25)};
// The rain is brighter and more colorful on the dial, to stand out in thin shapes.
const float GAIN = 3.5;
const float SATURATION = 2.5;

float px; // pixels per cqi

// Antialiased coverage at d cqi inside an edge.
float cover(float d) { return clamp(d*px+0.5, 0.0, 1.0); }

// Position along a hand (x) and distance from its center line (y).
vec2 onHand(vec2 p, vec2 dir) { return vec2(dot(p, dir), abs(p.x*dir.y-p.y*dir.x)); }

// Straight bar with a pencil point, like .clock-hand::after, grown by an edge.
float hand(vec2 h, float len, float width, float tail, float edge)
{
    float halfWidth = 0.5*width*clamp((len-h.x)/HAND_POINT, 0.0, 1.0)+edge;
    return cover(halfWidth-h.y)*cover(len+edge-h.x)*cover(h.x+tail+edge);
}
float minuteHand(vec2 h, float edge) { return hand(h, ${golden(0.5)}, ${golden(7.5)}, ${golden(4.5)}, edge); }

// The orange hand: line, tail bar and arrowhead.
float secondHand(vec2 h)
{
    float len = ${golden(0.25)};
    float tail = ${golden(3.25)};
    float halfWidth = max(0.75/px, 0.5*${golden(10.5)});
    if (h.x < HEAD-tail) halfWidth = 0.5*${golden(8.25)};
    float s = (len-h.x)/HEAD;
    if (s < 1.0)
    {
        float back = 1.0-(s-0.618)/0.382;
        halfWidth = HEAD*(s < 0.618 ? 0.5*s/0.618 : 0.04+0.46*back*back);
    }
    return cover(halfWidth-h.y)*cover(len-h.x)*cover(h.x+tail);
}

// How much of the rain shows at p on the dial.
float dialWindow(vec2 p)
{
    float w = texture(uNumbers, vec2(0.5+p.x*0.01, 0.5-p.y*0.01)).r;
    w *= 1.0-uWisp.z*step(0.9659*length(p), dot(p, uWisp.xy)); // 15 degrees either side
    w = max(w, hand(onHand(p, uHands[0]), ${golden(1.5)}, ${golden(6.5)}, ${golden(5.5)}, 0.0));
    // The minute hand has a thin black edge that keeps it apart from the rest.
    vec2 minute = onHand(p, uHands[1]);
    w *= 1.0-minuteHand(minute, max(1.0/px, ${golden(11.5)}));
    w = max(w, minuteHand(minute, 0.0));
    if (w == 0.0) return 0.0;
    // The orange hand and the center cap lie on top.
    return w*(1.0-secondHand(onHand(p, uHands[2])))*cover(length(p)-${golden(6.5)}-max(1.0/px, 0.14));
}

void main()
{
    vec2 fragCoord = gl_FragCoord.xy;
    vec2 uv = fragCoord/iResolution.xy;

    px = uDial.z/50.0;
    // Not fragCoord: while the window is resized, the old picture is stretched.
    vec2 p = (uv*uPage-uDial.xy)/px;
    float outside = cover(length(p)-50.0);
    float window = outside < 1.0 ? uOpen*dialWindow(p) : 0.0;
    float shown = max(outside, window);
    if (shown == 0.0) { fragColor = vec4(0.0); return; }

    // r = intensity, a = trail
    vec4 buf = uintBitsToFloat(texture(uParticles, uv).xy&0x3fffffffu).xxxy;

    vec3 col = (0.8 + (0.2*buf.r+0.1)*cos(buf.a*8.0+iTime+uv.xyx+vec3(0.2,3.2,4)))*((0.2*buf.a)+(1.2*buf.r)); // no rain, no light: pure black

    if (window > 0.0)
    {
        float gray = (col.r+col.g+col.b)/3.0;
        col = clamp(mix(vec3(gray), col, SATURATION)*GAIN, 0.0, 1.0);
    }

    // As opaque as it is bright, so the rain adds light to what is below it.
    fragColor = vec4(col, max(col.r, max(col.g, col.b)))*shown;
}`;

  // ----- GL state -----
  let canvas = null;
  let gl = null;
  let programs = null;
  let targets = null; // { w, h, states: [{ particles, direction, fbo } x2], depth }
  let hashTables = [null, null, null, null]; // { tex, fbo, size, base }
  let clockFace = null;
  let numberMask = null; // { tex, size }
  let maxTableSize = 0;
  let readIdx = 0;
  let frame = 0;
  let startTime = 0;
  let lastTime = 0;
  let rafId = null;
  let initialized = false;
  let failed = false;
  let resizeTimer = null;

  function compileShader(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.error("Shader compile error:", gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function buildProgram(vertexSrc, fragSrc) {
    const vs = compileShader(gl.VERTEX_SHADER, vertexSrc);
    const fs = compileShader(gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.error("Program link error:", gl.getProgramInfoLog(prog));
      return null;
    }
    const uniforms = {};
    const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < count; i++) {
      const { name } = gl.getActiveUniform(prog, i);
      uniforms[name] = gl.getUniformLocation(prog, name);
    }
    return { prog, uniforms };
  }

  function buildPrograms() {
    programs = {
      move: buildProgram(vertSrc("-1.0"), MOVE_SRC), // nearer than arrive
      arrive: buildProgram(vertSrc("0.0"), arriveSrc(tableWorley)),
      hash: buildProgram(vertSrc("0.0"), HASH_SRC),
      display: buildProgram(vertSrc("0.0"), DISPLAY_SRC),
    };
    return Object.values(programs).every(Boolean);
  }

  function createTexture(w, h, internalFormat) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    // Simulation depends on exact texel reads of neighbors: NEAREST + CLAMP.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texStorage2D(gl.TEXTURE_2D, 1, internalFormat, w, h);
    return tex;
  }

  function createFramebuffer(...attachments) {
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    attachments.forEach((tex, i) => {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, tex, 0);
    });
    gl.drawBuffers(attachments.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    return fbo;
  }

  function bindTexture(unit, tex) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
  }

  function releaseHashTable(i) {
    if (!hashTables[i]) return;
    gl.deleteTexture(hashTables[i].tex);
    gl.deleteFramebuffer(hashTables[i].fbo);
    hashTables[i] = null;
  }

  function releaseTargets() {
    if (!gl) return;
    hashTables.forEach((_, i) => releaseHashTable(i));
    if (!targets) return;
    targets.states.forEach((s) => {
      gl.deleteTexture(s.particles);
      gl.deleteTexture(s.direction);
      gl.deleteFramebuffer(s.fbo);
    });
    gl.deleteRenderbuffer(targets.depth);
    targets = null;
  }

  function allocTargets(w, h) {
    releaseTargets();

    const depth = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
    targets = { w, h, states: [], depth };

    for (let i = 0; i < 2; i++) {
      const particles = createTexture(w, h, gl.RG32UI);
      const direction = createTexture(w, h, gl.R32UI);
      const fbo = createFramebuffer(particles, direction);
      targets.states.push({ particles, direction, fbo });
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        releaseTargets();
        return false;
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    readIdx = 0;
    frame = 0;
    return true;
  }

  // ----- Wind hash tables -----

  // Range of noise cells each of the four worley calls can touch at time t, as
  // [[x0, x1], [y0, y1]]. The numbers mirror the calls in arriveSrc; the scales
  // are the extremes reachable given that worley() returns at most sqrt(2).
  function hashWindows(w, h, t) {
    const span = (lo, hi, s0, s1) => [
      Math.floor(Math.min(lo / s0, lo / s1)) - 1,
      Math.floor(Math.max(hi / s0, hi / s1)) + 1,
    ];
    const stretch = 1 + 0.2 * 14.1422;
    return [
      [
        span(40.42 * t, w * 0.25 + 40.42 * t, 64, 64),
        span(-20 * t, h * 0.25 - 20 * t, 64, 64),
      ],
      [
        span(923.324 - 2.2 * t, w * 0.1 + 923.324 - 2.2 * t, 7.9079, 8.0213),
        span(10.234 + 10.42 * t, h * 0.1 + 10.234 + 10.42 * t, 7.9079, 8.0213),
      ],
      [
        span(90.1921, w * 0.02 * stretch + 90.1921, 4, 4.2829),
        span(403.32, h * 0.02 * stretch + 403.32, 4, 4.2829),
      ],
      [
        span(90.1921, w * 0.02 + 90.1921, 4, 4.2829),
        span(4.2182, h * 0.02 + 4.2182, 4, 4.2829),
      ],
    ];
  }

  // The first two windows drift with time: which axes grow toward +.
  const HASH_DRIFT = [[true, false], [false, true], [true, true], [true, true]];
  const HASH_SLACK = 6; // spare cells, so drifting tables refill rarely

  // Makes the tables cover time t. Returns false if one would be too large (the
  // second window widens as t grows, reaching that after many hours).
  function updateHashTables(w, h, t) {
    const windows = hashWindows(w, h, t);
    for (let i = 0; i < 4; i++) {
      const range = windows[i];
      const need = range.map(([lo, hi]) => hi - lo + 1);
      let table = hashTables[i];
      if (
        table &&
        range.every(([lo, hi], j) => lo >= table.base[j] && hi < table.base[j] + table.size[j])
      ) {
        continue;
      }

      if (!table || need[0] > table.size[0] || need[1] > table.size[1]) {
        const size = need.map((n) => n + (i < 2 ? HASH_SLACK : 0));
        if (Math.max(size[0], size[1]) * 3 > maxTableSize) return false;
        releaseHashTable(i);
        const tex = createTexture(size[0] * 3, size[1] * 3, gl.RG32UI);
        table = hashTables[i] = { tex, fbo: createFramebuffer(tex), size, base: [0, 0] };
      }

      // Put the slack on the side the window is heading for.
      table.base = range.map(([lo, hi], j) => (HASH_DRIFT[i][j] ? lo : hi - table.size[j] + 1));
      gl.useProgram(programs.hash.prog);
      gl.bindFramebuffer(gl.FRAMEBUFFER, table.fbo);
      gl.viewport(0, 0, table.size[0] * 3, table.size[1] * 3);
      gl.uniform2i(programs.hash.uniforms.uBase, table.base[0], table.base[1]);
      gl.uniform1f(programs.hash.uniforms.uOne, 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    return true;
  }

  function releaseNumberMask() {
    if (numberMask) gl.deleteTexture(numberMask.tex);
    numberMask = null;
  }

  // Draws the numbers' shapes into a texture, at twice the dial's size for
  // smooth edges. Only needed again when the dial changes size. Reads the orange
  // copies of the numbers, because intro.js changes the others while it draws.
  function updateNumberMask() {
    const size = clockFace.offsetWidth;
    if (numberMask && numberMask.size === size) return;
    releaseNumberMask();

    const mask = document.createElement("canvas");
    mask.width = mask.height = size * 2;
    const ctx = mask.getContext("2d");
    ctx.scale(2, 2);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "#fff";
    ctx.textAlign = "center";
    clockFace.querySelectorAll("#clock-hour-marks-accent .clock-number").forEach((el) => {
      const { fontWeight, fontSize, fontFamily } = getComputedStyle(el);
      ctx.font = `${fontWeight} ${fontSize} ${fontFamily}`;
      const text = ctx.measureText(el.textContent);
      ctx.fillText(
        el.textContent,
        (parseFloat(el.style.left) / 100) * size,
        (parseFloat(el.style.top) / 100) * size +
          (text.fontBoundingBoxAscent - text.fontBoundingBoxDescent) / 2
      );
    });

    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, mask);
    numberMask = { tex, size };
  }

  // Tells the display pass where the clock is and which way its hands point.
  function useDial(uniforms) {
    gl.activeTexture(gl.TEXTURE1);
    updateNumberMask();
    bindTexture(1, numberMask.tex);
    gl.uniform1i(uniforms.uNumbers, 1);

    // Measured every frame because the clock shrinks a little while pressed.
    const face = clockFace.getBoundingClientRect();
    const page = canvas.getBoundingClientRect();
    gl.uniform2f(uniforms.uPage, page.width, page.height);
    gl.uniform3f(
      uniforms.uDial,
      face.left + face.width / 2 - page.left,
      page.bottom - (face.top + face.height / 2),
      face.width / 2
    );
    const { hour, minute, second, open, wisp } = window.DackdelHands;
    gl.uniform1f(uniforms.uOpen, open);
    // Fades out and back in during the first and last tenth of the number's turn.
    const time = wisp ? (performance.now() - wisp.start) / wisp.time : 0;
    const angle = ((wisp?.angle ?? 0) * Math.PI) / 180;
    gl.uniform3f(
      uniforms.uWisp,
      Math.sin(angle),
      Math.cos(angle),
      Math.min(Math.max(Math.min(time, 1 - time) * 10, 0), 1)
    );
    gl.uniform2fv(
      uniforms["uHands[0]"],
      [hour, minute, second].flatMap((deg) => {
        const a = (deg * Math.PI) / 180;
        return [Math.sin(a), Math.cos(a)];
      })
    );
  }

  function sizeCanvas() {
    // Run sim + display at CSS pixel resolution (dpr 1): particles move one
    // texel per frame, so this keeps rain speed consistent and cost down.
    canvas.width = Math.max(1, window.innerWidth);
    canvas.height = Math.max(1, window.innerHeight);
  }

  function initGL() {
    if (initialized || failed) return !failed;

    canvas = document.getElementById("shader-bg");
    if (!canvas) {
      failed = true;
      return false;
    }

    gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    });
    if (!gl || !buildPrograms()) {
      failed = true;
      return false;
    }
    maxTableSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 4095);

    sizeCanvas();
    if (!allocTargets(canvas.width, canvas.height)) {
      failed = true;
      return false;
    }

    clockFace = document.querySelector(".glass-clock-face");
    // Draw the numbers again if their font arrives late.
    document.fonts?.load("500 16px Inter").then(releaseNumberMask, () => {});

    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        // While off there is nothing to do; start() re-sizes on the next enable.
        if (!document.body.classList.contains("shader-on")) return;
        if (rafId == null) return start(); // an earlier resize failed: retry
        sizeCanvas();
        if (!allocTargets(canvas.width, canvas.height)) stop();
      }, 200);
    });

    // The clock restarts its loop when the tab is shown again. Get back in line
    // behind it, so each frame uses the hands' new angles.
    document.addEventListener("visibilitychange", () => {
      if (document.hidden || rafId == null) return;
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(render);
    });

    // Phones can take the GPU away from a background tab. Rebuild when it
    // comes back, and carry on if the rain was on.
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      stop();
    });
    canvas.addEventListener("webglcontextrestored", () => {
      numberMask = null;
      failed = !buildPrograms();
      if (!failed && document.body.classList.contains("shader-on")) start();
    });

    initialized = true;
    return true;
  }

  function useSimProgram({ prog, uniforms }, w, h, t, dt) {
    gl.useProgram(prog);
    gl.uniform1i(uniforms.uParticles, 0);
    gl.uniform1i(uniforms.uDirection, 1);
    gl.uniform2f(uniforms.iResolution, w, h);
    gl.uniform1f(uniforms.iTime, t);
    gl.uniform1f(uniforms.iTimeDelta, dt);
    gl.uniform1i(uniforms.iFrame, frame);
  }

  function render(nowMs) {
    rafId = requestAnimationFrame(render);

    const now = nowMs * 0.001;
    // Clamp dt so tab switches don't blow up the gravity mix.
    const dt = Math.min(Math.max(now - lastTime, 0.001), 0.05);
    lastTime = now;
    const t = now - startTime;
    const { w, h, states } = targets;
    const src = states[readIdx];
    const dst = states[1 - readIdx];

    const useTables = updateHashTables(w, h, t);
    if (!useTables && !programs.arriveDirect) {
      // Rarely needed, so compiled on first use to keep the first click quick.
      programs.arriveDirect = buildProgram(vertSrc("0.0"), arriveSrc(directWorley));
      if (!programs.arriveDirect) return stop();
    }

    // Simulation pass: read previous frame, write the other buffer.
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo);
    gl.viewport(0, 0, w, h);
    bindTexture(0, src.particles);
    bindTexture(1, src.direction);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    gl.depthMask(true);
    // Every cell is drawn, but clearing spares mobile-style (tiled) GPUs from
    // loading the old contents first.
    gl.clearBufferfv(gl.DEPTH, 0, [1]);
    gl.clearBufferuiv(gl.COLOR, 0, [0, 0, 0, 0]);
    gl.clearBufferuiv(gl.COLOR, 1, [0, 0, 0, 0]);

    useSimProgram(programs.move, w, h, t, dt);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Cells the move draw discarded still have the far depth, so only they pass.
    gl.depthMask(false);
    const arrive = useTables ? programs.arrive : programs.arriveDirect;
    useSimProgram(arrive, w, h, t, dt);
    if (useTables) {
      hashTables.forEach((table, i) => {
        bindTexture(2 + i, table.tex);
        gl.uniform1i(arrive.uniforms["uHash" + i], 2 + i);
        gl.uniform2i(arrive.uniforms["uHashBase" + i], table.base[0], table.base[1]);
      });
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.DEPTH_TEST);
    gl.invalidateFramebuffer(gl.FRAMEBUFFER, [gl.DEPTH_ATTACHMENT]);

    // Display pass: colorize the freshly written buffer to the screen.
    const { prog, uniforms } = programs.display;
    gl.useProgram(prog);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    bindTexture(0, dst.particles);
    gl.uniform1i(uniforms.uParticles, 0);
    gl.uniform2f(uniforms.iResolution, w, h);
    gl.uniform1f(uniforms.iTime, t);
    useDial(uniforms);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Dim the hands and numbers (style.css) as the rain falls past them. New
    // rain always starts at frame 0, so after a resize they start out white too.
    const fallen = Math.min(frame / (1.5 * h), 1);
    if (frame % 10 === 0 && frame < 1.5 * h + 10) {
      clockFace.style.setProperty("--rain", (fallen * fallen).toFixed(4));
    }

    readIdx = 1 - readIdx;
    frame++;
  }

  function start() {
    if (rafId != null) return;
    // Targets are released on stop() to reclaim GPU memory, so rebuild them
    // (and pick up any window resize that happened while off).
    sizeCanvas();
    if (!targets) {
      if (!allocTargets(canvas.width, canvas.height)) return;
    }
    const now = performance.now() * 0.001;
    if (!startTime) startTime = now;
    lastTime = now;
    rafId = requestAnimationFrame(render);
  }

  function stop() {
    if (rafId != null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    releaseTargets();
  }

  function setEnabled(on, toggle) {
    if (on && !initGL()) {
      // WebGL2 unavailable: hide the toggle entirely.
      if (toggle) toggle.style.display = "none";
      document.body.classList.remove("shader-on");
      return;
    }
    document.body.classList.toggle("shader-on", on);
    if (toggle) toggle.setAttribute("aria-pressed", String(on));
    if (on) {
      start();
    } else {
      stop();
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const toggle = document.getElementById("shader-toggle");
    if (!toggle) return;

    toggle.addEventListener("click", () => {
      setEnabled(!document.body.classList.contains("shader-on"), toggle);
    });

    // Leaving dark mode forces the shader off. Entering dark mode never
    // auto-starts it — the leaf must be clicked explicitly.
    new MutationObserver(() => {
      if (
        !document.body.classList.contains("dark-mode") &&
        document.body.classList.contains("shader-on")
      ) {
        setEnabled(false, toggle);
      }
    }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  });
})();
