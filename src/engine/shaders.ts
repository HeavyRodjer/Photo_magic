// GLSL of the photo graph. All light maths (flare subtraction, exposure, glow) happens in linear light.

import { GLARES, TILE_H, TILE_W } from './smear';

const HEAD = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 v;
out vec4 o;
float lum(vec3 c){ return dot(c, vec3(.2126,.7152,.0722)); }
vec3 toLin(vec3 c){ return mix(c/12.92, pow((max(c,0.)+.055)/1.055, vec3(2.4)), step(.04045,c)); }
vec3 toSrgb(vec3 c){ c=max(c,0.); return mix(c*12.92, 1.055*pow(max(c,1e-7),vec3(1./2.4))-.055, step(.0031308,c)); }
float logL(float y){ return clamp(log2(y+.001)*.1+1., 0., 1.2); }
`;

/** Plain copy / box downsample (bilinear 2x2). */
export const COPY = `${HEAD}
uniform sampler2D uTex;
void main(){ o = texture(uTex, v); }`;

// ---------- Flare layers (computed once at analysis resolution, shared by preview and export) ----------

/** One instanced quad per detected ray: the corridor around the ray. */
export const RAY_VERT = `#version 300 es
layout(location=0) in vec4 aA; // origin.xy, dir.xy (px)
layout(location=1) in vec4 aB; // lamp radius, length, corridor half width
layout(location=2) in vec4 aC; // light colour of the ray (max channel = 1)
uniform vec2 uSize;
out vec2 vTS; flat out vec4 fA; flat out vec4 fB; flat out vec4 fC;
void main(){
  vec2 c = vec2(gl_VertexID&1, gl_VertexID>>1);
  float t = mix(aB.x*.7, aB.y, c.x), s = mix(-aB.z, aB.z, c.y);
  vec2 p = aA.xy + aA.zw*t + vec2(-aA.w,aA.z)*s;
  vTS = vec2(t,s); fA=aA; fB=aB; fC=aC;
  gl_Position = vec4(p/uSize*2.-1., 0., 1.);
}`;

/**
 * Directional streak estimation. Each tap along the ray gives "excess over both sides of the corridor", reduced to one
 * amplitude in the colour of the ray. The MEDIAN along the ray keeps only what is stretched along it: windows, signs and
 * edges are outliers. A streak is also symmetric across its axis, an object edge is not: min(E(s), E(-s)) rejects edges.
 */
export const RAY_FRAG = `#version 300 es
precision highp float;
in vec2 vTS; flat in vec4 fA; flat in vec4 fB; flat in vec4 fC;
uniform sampler2D uSrc; uniform vec2 uSize;
out vec4 o;
float amp(vec3 e){ vec3 q = e/max(fC.rgb, vec3(.12)); float mn = min(q.r,min(q.g,q.b)); return min(dot(e,vec3(1.))/dot(fC.rgb,vec3(1.)), mn*1.35+.0008); }
vec3 at(float t, float s){ return texture(uSrc, (fA.xy + fA.zw*t + vec2(-fA.w,fA.z)*s)/uSize).rgb; }
float med(float t, float s, float spread, float sb){
  float a[21]; int n = 0;
  for(int i=-10;i<=10;i++){
    float tt = t + float(i)*.1*spread;
    vec2 p = (fA.xy + fA.zw*tt + vec2(-fA.w,fA.z)*s)/uSize;
    if(tt<fB.x || p.x<0.||p.y<0.||p.x>1.||p.y>1.) continue;
    a[n++] = amp(at(tt,s) - mix(at(tt,-sb), at(tt,sb), (s+sb)/(2.*sb))) * tt/t; // light falls off roughly as 1/t
  }
  if(n==0) return 0.;
  for(int i=1;i<n;i++){ float x=a[i]; int j=i-1; for(;j>=0&&a[j]>x;j--) a[j+1]=a[j]; a[j+1]=x; }
  return (n&1)==1 ? a[n/2] : .5*(a[n/2-1]+a[n/2]);
}
void main(){
  float t=vTS.x, s=vTS.y, r=fB.x, len=fB.y, sb=fB.z;
  float spread = clamp(t*.24, 4., 60.);
  float f = max(0., min(med(t,s,spread,sb), med(t,-s,spread,sb)*1.3+.001));
  f *= 1.-smoothstep(.75,1.,abs(s)/sb);
  f *= smoothstep(r*.9, r*2.6, t) * (1.-smoothstep(.82,1.,t/len));
  o = vec4(f*fC.rgb,1.);
}`;

/** Measured isotropic glow of one lamp: its radial profile, stored as a row of uProf. */
export const HALO_VERT = `#version 300 es
layout(location=0) in vec4 aA; // centre.xy, radius, row
uniform vec2 uSize;
out vec2 vP; flat out vec4 fA;
void main(){
  vec2 c = vec2(gl_VertexID&1, gl_VertexID>>1)*2.-1.;
  vP = c; fA = aA;
  gl_Position = vec4((aA.xy + c*aA.z)/uSize*2.-1., 0., 1.);
}`;
export const HALO_FRAG = `#version 300 es
precision highp float;
in vec2 vP; flat in vec4 fA; uniform sampler2D uProf; uniform float uBins;
out vec4 o;
void main(){
  float d = length(vP); if(d>=1.) discard;
  o = vec4(texture(uProf, vec2((sqrt(d)*(uBins-1.)+.5)/uBins, fA.w))*vec4(vec3(1.-smoothstep(.85,1.,d)),1.));
}`;

export const SUB = `${HEAD}
uniform sampler2D uTex, uRay;
void main(){ o = vec4(max(texture(uTex,v).rgb-texture(uRay,v).rgb,0.),1.); }`;

/** Separable minimum filter (local dark floor). */
export const ERODE = `${HEAD}
uniform sampler2D uTex; uniform vec2 uDir; uniform float uR;
void main(){ vec3 m = vec3(1e3); for(int i=-5;i<=5;i++) if(abs(float(i))<=uR) m = min(m, texture(uTex, v+uDir*float(i)).rgb); o = vec4(m,1.); }`;

/** Separable Gaussian, 17 taps, sigma = 4 * |uDir| texels. */
export const BLUR = `${HEAD}
uniform sampler2D uTex; uniform vec2 uDir;
void main(){ vec4 a=vec4(0.); float w=0.; for(int i=-8;i<=8;i++){ float k=exp(-float(i*i)/32.); a+=texture(uTex,v+uDir*float(i))*k; w+=k; } o=a/w; }`;

// ---------- Full-resolution stages (tileable: every global map is sampled through g) ----------

const TILE = `uniform vec4 uTile; // x, y, w, h of this tile inside the whole image, 0..1
vec2 G(){ return uTile.xy + v*uTile.zw; }
`;

/**
 * Base: manual erase -> flare subtraction -> Face Lock.
 * With mask = 1 the original pixel is written back, whatever happened before.
 */
export const BASE = `${HEAD}${TILE}
uniform sampler2D uSrc, uFill, uLow, uRay, uHalo, uDark, uMask;
uniform float uRayK, uHaloK, uHasErase, uLock;
void main(){
  vec2 g = G();
  vec3 src = toLin(texture(uSrc, v).rgb), c = src;
  if(uHasErase>.5){
    vec4 f = texture(uFill,g), l = texture(uLow,g);
    if(f.a>.002) c = mix(c, max(f.rgb + clamp(c-l.rgb, -l.a, l.a), 0.), min(f.a,1.));
  }
  if(uRayK+uHaloK>0.){
    vec4 hh = texture(uHalo,g); vec3 h = hh.rgb, dk = texture(uDark,g).rgb, q = dk*.93/max(h,vec3(1e-5));
    float room = max(lum(dk)-hh.a*.72, 0.)/max(lum(h),1e-5); // never darker than the surroundings of the lamp
    h *= min(min(1.,room), min(q.r,min(q.g,q.b))); // limited as a whole: the glow keeps its colour, shadows are not crushed
    float near = lum(h); h /= 1.+near*8.; // the haze goes, the glow right at the lamp stays: no cut-out rim around it
    vec3 f = texture(uRay,g).rgb*uRayK/(1.+near*4.), z = max(c-f, vec3(0.));
    float d = min(1., min(z.r/max(f.r,1e-5), min(z.g/max(f.g,1e-5), z.b/max(f.b,1e-5)))*6.+.35); // ease off before a channel hits zero
    f = f*d + h*uHaloK;
    z = max(c-f, c*.04);
    z = max(z, lum(z)*min(vec3(1.), c/max(lum(c),1e-5))); // a white wall must not turn teal, purple or brown under light of another colour
    c = mix(z, c, smoothstep(.8,.97,min(c.r+.25,min(c.g+.25,c.b+.4)))); // clipped = the lamp itself: keep it
  }
  float m = texture(uMask,g).r*uLock;
  o = vec4(m>.996 ? src : mix(c,src,m), 1.);
}`;

/** Edge-aware denoise: luma and chroma are filtered separately, chroma much wider. */
export const DENOISE = `${HEAD}${TILE}
uniform sampler2D uTex, uMask; uniform vec2 uPx; uniform float uK, uLock;
vec3 ycc(vec3 c){ c = sqrt(max(c,0.)); float y=dot(c,vec3(.299,.587,.114)); return vec3(y, c.b-y, c.r-y); }
void main(){
  vec4 s = texture(uTex,v); vec3 c = ycc(s.rgb);
  float k = uK*(1.-texture(uMask,G()).r*uLock);
  if(k<.004){ o=s; return; }
  float sy = (.012+.075*k)*(1.35-min(c.x,1.)), sc = .03+.16*k;
  float yA=0., yW=0.; vec2 cA=vec2(0.); float cW=0.;
  for(int j=-2;j<=2;j++) for(int i=-2;i<=2;i++){
    vec2 d = vec2(i,j); float g = exp(-dot(d,d)*.18);
    vec3 a = ycc(texture(uTex, v+d*uPx).rgb);
    float dy = (a.x-c.x)/sy; float w = g*exp(-.5*dy*dy); yA+=a.x*w; yW+=w;
    vec3 b = ycc(texture(uTex, v+d*uPx*3.1).rgb);
    vec3 q = (b-c)/vec3(sy*3.,sc,sc); w = g*exp(-.5*dot(q,q)); cA+=b.yz*w; cW+=w;
  }
  float y = mix(c.x, yA/yW, min(1.,k*1.15)*.9); vec2 cc = mix(c.yz, cA/cW, min(1.,k*1.6));
  vec3 r = vec3(cc.y+y, 0., cc.x+y); r.g = (y-.299*r.r-.114*r.b)/.587;
  r = max(r,0.); o = vec4(r*r,1.);
}`;

/** Guided-filter statistics of log luminance: (l, l*l, dark channel, person mask). */
export const GUIDE_A = `${HEAD}
uniform sampler2D uTex, uDark, uMask;
void main(){ float l = logL(lum(texture(uTex,v).rgb)); vec3 d=texture(uDark,v).rgb; o = vec4(l, l*l, min(d.r,min(d.g,d.b)), texture(uMask,v).r); }`;
export const GUIDE_B = `${HEAD}
uniform sampler2D uTex;
void main(){ vec4 s = texture(uTex,v); float var = max(0., s.y-s.x*s.x), a = var/(var+.0025); o = vec4(a, (1.-a)*s.x, s.z, s.w); }`;
/** Only small, really bright areas feed the specular glow. */
export const GLOW_A = `${HEAD}
uniform sampler2D uTex;
void main(){ vec3 c = texture(uTex,v).rgb; o = vec4(c*smoothstep(.55,.95,max(c.r,max(c.g,c.b))),1.); }`;

/** Look stage shared by the editor and the live viewfinder. */
const LOOK = `
uniform sampler3D uLut; uniform float uLutN, uLook, uRoll, uGlow, uGrain, uVig, uFlash, uAspect, uSeed;
// Highlight roll-off: linear below the knee, then a smooth shoulder that reaches 1 at ~4x.
vec3 roll(vec3 c, float k){
  if(k<=0.) return c;
  float a = mix(1.,.55,k); vec3 x = max(c-a,0.)/(1.-a+1e-4);
  vec3 s = a + (1.-a)*(1.-exp(-x*.85))*1.02;
  return mix(c, s, step(a,c));
}
vec3 lut(vec3 c){ c = clamp(c,0.,1.); return texture(uLut, (c*(uLutN-1.)+.5)/uLutN).rgb; }
// Flash: bright near subject, light falling off into the background. near = person mask or frame centre.
vec3 flash(vec3 c, vec2 g, float near){
  vec2 d = (g-vec2(.5,.54))*vec2(uAspect,1.)/max(1.,uAspect);
  float n = max(near, exp(-dot(d,d)*7.)*.62);
  return c*exp2(uFlash*mix(-1.05,.46,n));
}
float vignette(vec2 g){ vec2 d=(g-.5)*vec2(uAspect,1.)/sqrt(uAspect*uAspect+1.)*2.; float r=dot(d,d); return 1.-uVig*r*r*.9; }
float hash(vec2 p){ vec3 q = fract(vec3(p.xyx)*.1031); q += dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y)*2.-1.; }
vec3 grain(vec3 c, vec2 px){
  if(uGrain<=0.) return c;
  float y = dot(c,vec3(.3,.59,.11)), a = uGrain*(.25+.75*smoothstep(0.,.35,y))*(1.-.75*smoothstep(.55,1.,y));
  float n = noise(px+uSeed)*.65 + noise(px*2.03+17.+uSeed)*.5;
  vec3 col = vec3(noise(px*1.1+41.),noise(px*1.1+83.),noise(px*1.1+127.))*.22;
  return c + (n+col)*a;
}
`;

export const FINAL = `${HEAD}${TILE}${LOOK}
uniform sampler2D uTex, uGuide, uGlowT, uMask;
uniform vec2 uPx, uImg; uniform vec3 uGain; uniform vec4 uTone; // highlights, shadows, whites, blacks
uniform float uContrast, uDehaze, uClarity, uSharp, uVib, uSat, uLock, uShow, uSoft, uHold;
void main(){
  vec2 g = G();
  vec3 c = texture(uTex, v).rgb; vec4 gd = texture(uGuide, g);
  float m = texture(uMask,g).r, open = 1.-m*uLock;
  if(uSharp>0.){
    float y = sqrt(lum(c)), a=0., mn=y, mx=y;
    for(int j=-1;j<=1;j++) for(int i=-1;i<=1;i++){ float e = sqrt(lum(texture(uTex, v+vec2(i,j)*uPx).rgb)); a += e*(i==0&&j==0?4.:(i==0||j==0?2.:1.)); mn=min(mn,e); mx=max(mx,e); }
    a /= 16.; float near = mx-mn;
    // The same on two larger scales: edges softened by motion or a cheap lens. All sides are averages, so grain stays as it is
    vec2 R = 3./uImg/uTile.zw; float r1 = 0., r2 = 0.;
    for(int j=0;j<8;j++){
      vec2 q = R*vec2(cos(float(j)*.7854),sin(float(j)*.7854));
      float e = sqrt(lum(texture(uTex, v+q).rgb)), f = sqrt(lum(texture(uTex, v+q*2.).rgb));
      r1 += e/8.; r2 += f/8.; mn=min(mn,e); mx=max(mx,e);
    }
    float d = y-a; d = sign(d)*max(abs(d)-.0035,0.)*2.6;
    float w = a-r1; d += sign(w)*max(abs(w)-.009,0.)*2.8;
    float edge = smoothstep(.05,.2,mx-mn)*(1.-smoothstep(.45,.8,near/(mx-mn+.001))); // a real edge, not grain, and still a soft one: it gets steeper
    d = d*(.85+1.2*edge) + (r1-r2)*2.*edge;
    d *= smoothstep(.03,.09,mx-mn); // grain alone is not detail
    d = mix(d, min(d,0.), smoothstep(.62,.8,mx)); // beside a lamp only darker: its glow must not grow
    // but never darker or brighter than what is already beside it: no outlines around letters and lamps
    float y2 = max(clamp(y+d*uSharp*open, mn-.012, mx+.012), 0.); c *= (y2*y2+1e-5)/(y*y+1e-5);
  }
  if(uDehaze>0.){ float k = uDehaze*.92*gd.b*(1.-gd.a*uLock); c = max(c-k,0.)/(1.-min(k,.7)); }
  else if(uDehaze<0.) c = mix(c, vec3(max(gd.b*1.6,.12)), -uDehaze*.4*(1.-gd.a*uLock));
  float l = logL(lum(c)), b = gd.r*l+gd.g;
  float ev = uTone.x*1.35*smoothstep(.8,1.,b) + uTone.y*1.8*(1.-smoothstep(.42,.82,b))*smoothstep(.02,.3,b);
  ev += (l-b)*10.*uClarity*.75*open*smoothstep(.1,.5,b)*(1.-smoothstep(.92,1.02,l)*.7);
  c *= exp2(ev)*uGain;
  if(uFlash>0.) c = flash(c, g, smoothstep(.15,.85,gd.a));
  c += texture(uGlowT,g).rgb*uGlow*open;
  if(uVig>0.) c *= vignette(g);
  c = roll(c, max(uRoll, uSoft));
  vec3 e = toSrgb(c);
  if(uContrast!=0.||uTone.z!=0.||uTone.w!=0.){
    e = clamp(e,0.,1.);
    e += uContrast*3.*e*(1.-e)*(e-.44);
    e += uTone.z*.26*e*e*e + uTone.w*.22*pow(1.-e,vec3(4.))*smoothstep(0.,.02,e+max(uTone.w,0.));
    e = clamp(e,0.,1.);
  }
  if(uHold>0.){ e = clamp(e,0.,1.); e -= uHold*e*e*e*(1.-e); } // the same line in LIVE
  if(uVib!=0.||uSat!=0.){
    float y = dot(e,vec3(.2126,.7152,.0722)), mx=max(e.r,max(e.g,e.b)), mn=min(e.r,min(e.g,e.b)), s=(mx-mn)/(mx+1e-4);
    float skin = smoothstep(0.,.12,e.r-e.g)*smoothstep(0.,.08,e.g-e.b);
    e = max(mix(vec3(y), e, 1.+uSat+uVib*(1.-s)*(1.-.55*skin)), 0.);
  }
  if(uLook>0.) e = mix(e, lut(e), uLook);
  e = grain(e, g*uImg);
  e += (hash(g*uImg+3.)-.5)*.8/255.*open; // sub-LSB dither: hides banding, never changes an exact 8-bit value
  if(uShow>.5) e = mix(e*.55, vec3(1.,.69,.13), m*.55);
  o = vec4(e,1.);
}`;

/** Largest shift of the viewfinder picture between a search and its use, pixels of the 128 px copy */
const REACH = 11;
export const SHIFTS = REACH * 2 + 1;
/** Where the picture has moved since the frame that was searched: one pixel per tried shift, the mean difference of both */
export const SHIFT = `${HEAD}
uniform sampler2D uNow, uRef; uniform vec2 uPx; uniform vec4 uMove;
const vec3 Y = vec3(.3,.59,.11);
void main(){
  vec2 d = (floor(gl_FragCoord.xy)-float(${REACH}))*uPx; float s = 0., n = 0.;
  for(int j=0;j<20;j++) for(int i=0;i<16;i++){
    vec2 p = (vec2(i,j)+.5)/vec2(16.,20.), q = p*uMove.zw+uMove.xy+d;
    if(q!=clamp(q,0.,1.)) continue;
    s += min(abs(dot(texture(uNow,p).rgb-texture(uRef,q).rgb,Y)),.25); n++;
  }
  o = vec4(n>75. ? s/n*4. : 1., 0., 0., 1.); }`;
/** The best of them, finer than a pixel, and how clear it is */
export const BEST = `${HEAD}
uniform sampler2D uCost;
float at(ivec2 p){ return texelFetch(uCost,p,0).r; }
float sub(float l,float c,float r){ return (l-r)/(2.*max(max(l-c,r-c),1e-5)); }
void main(){
  const int N = ${REACH * 2 + 1}; ivec2 b = ivec2(${REACH}); float top = at(b)*.97, sum = 0.; // standing still is the first guess
  for(int y=0;y<N;y++) for(int x=0;x<N;x++){ float c = at(ivec2(x,y)); sum += c; if(c<top){ top = c; b = ivec2(x,y); } }
  bool rim = b.x==0||b.y==0||b.x==N-1||b.y==N-1;
  vec2 f = rim ? vec2(0.) : vec2(sub(at(b-ivec2(1,0)),at(b),at(b+ivec2(1,0))), sub(at(b-ivec2(0,1)),at(b),at(b+ivec2(0,1))));
  o = vec4((vec2(b)+f)/float(N-1), rim ? 0. : 1.-smoothstep(.55,.85,at(b)/max(sum/float(N*N),1e-4)), 1.); }`;
/** Where the lamps of the search are in this frame: the shift says about where, the brightest disc there says exactly. One pixel for each: how far beside, shares of SPOT long sides, and whether it is there: 1 yes, .5 it is outside the frame, 0 no */
const SPOT = 0.13;
export const SPOTS = `${HEAD}
uniform sampler2D uView, uShift; uniform vec4 uGlare[${GLARES}], uBright[${GLARES}], uMove; uniform vec2 uPx, uTiny;
float low(vec2 p){ vec3 c = toLin(texture(uView,p).rgb); return p==clamp(p,0.,1.) ? min(c.r,min(c.g,c.b)) : 0.; }
void main(){
  int n = int(gl_FragCoord.x); vec4 l = uGlare[n], b = uBright[n]; vec2 D = max(1./uPx.x,1./uPx.y)*uPx;
  vec3 m = texelFetch(uShift,ivec2(0),0).rgb; vec2 from = (l.xy-(m.xy*2.-1.)*float(${REACH})*uTiny-uMove.xy)/uMove.zw, p = from;
  float R = mix(.09,.03,m.z), top = -1., is = 0.;
  if(b.y>0.) for(int j=-12;j<=12;j++) for(int i=-12;i<=12;i++){
    vec2 e = vec2(i,j)/12.; float s = low(from+e*R*D)/9.;
    for(int k=1;k<9;k++) s += low(from+(e*R+vec2(cos(float(k)*.7854),sin(float(k)*.7854))*b.x*.7)*D)/9.;
    if(s-dot(e,e)*b.y*.12>top){ top = s-dot(e,e)*b.y*.12; is = s; p = from+e*R*D; }
  }
  bool found = b.y>0. && is>b.y*mix(.88,.6,m.z); // after a jerk only the lamp itself will do, not the root of its streak
  if(found) for(int k=0;k<4;k++){
    vec2 s = vec2(0.); float t = 0.;
    for(int j=-8;j<=8;j++) for(int i=-8;i<=8;i++){ vec2 e = vec2(i,j)/8.; float w = smoothstep(.7,.95,low(p+e*l.w*D)/is); s += e*w; t += w; }
    if(t>0.) p += s/t*l.w*D;
  }
  vec2 d = found ? (p-from)/D/${SPOT} : vec2(0.), rim = b.x*2.*D;
  o = vec4((clamp(d,-1.,1.)*127.+128.)/255., found ? 1. : from==clamp(from,rim,1.-rim) ? 0. : .5, 1.); }`;
/** The light of the lens in this frame, square roots: every lamp has its own around it, wherever it is now, and the rest goes where the picture went. Nowhere more than what is brighter there than the picture beside it: no dark streak can come out */
export const LIGHT = `${HEAD}
uniform sampler2D uView, uTiles, uSpots, uRest, uShift; uniform vec4 uGlare[${GLARES}], uMove; uniform vec2 uPx, uTiny; uniform float uLamps, uBorder, uScale;
vec3 at(vec2 p){ return toLin(texture(uView,p).rgb); }
void low(vec3 c,inout vec3 a,inout vec3 b){ b = min(b,max(a,c)); a = min(a,c); } // the two darkest: a thin dark line beside is not the ground
vec3 cap(vec3 f,vec3 room){ room = max(room,0.); float e = max(f.r,max(f.g,f.b))*.3+1e-5; vec3 k = (room+e)/(f+e); return min(f*min(1.,min(k.r,min(k.g,k.b))*1.3),room); } // all colours by about the same share: no tint is left
void main(){
  vec3 m = texelFetch(uShift,ivec2(0),0).rgb, here = at(v), sum = vec3(0.); vec2 went = (m.xy*2.-1.)*float(${REACH})*uTiny; float D = max(1./uPx.x,1./uPx.y);
  for(int i=0;i<int(uLamps);i++){
    vec4 l = uGlare[i]; vec3 s = texelFetch(uSpots,ivec2(i,0),0).rgb;
    vec2 c = (l.xy-went-uMove.xy)/uMove.zw+(s.xy*255.-128.)/127.*${SPOT}*D*uPx, q = (v-c)/uPx/D; float r = length(q), z = r*uScale/l.z;
    if(z>=1.||r<1e-4) continue;
    vec3 f = texture(uTiles,vec2((fract(atan(q.y,q.x)/6.2831853)*${TILE_W}.+.5)/${TILE_W + 1}.,(float(i*${TILE_H})+pow(z,.6666667)*${TILE_H - 1}.+.5)/${TILE_H * GLARES}.)).rgb; f *= f*(s.z>.9 ? 1. : s.z>.4 ? smoothstep(.4,.8,m.z) : 0.);
    if(max(f.r,max(f.g,f.b))<2e-4) continue;
    vec3 a = vec3(1.), b = a, a2 = a, b2 = a;
    for(int k=1;k<7;k++){ float t = min(float(k*k)*.0017+float(k)*.005,r*.27*float(k)), C = cos(t/r), S = sin(t/r); low(at(c+vec2(q.x*C-q.y*S,q.x*S+q.y*C)*D*uPx),a,a2); low(at(c+vec2(q.x*C+q.y*S,q.y*C-q.x*S)*D*uPx),b,b2); }
    sum = max(sum,cap(f,here-max(a2,b2)));
  }
  if(uBorder>0.){
    vec2 q = v*uMove.zw+uMove.xy+went;
    vec3 f = texture(uRest,q).rgb; f *= f*m.z*(1.-smoothstep(0.,uMove.z>1.01?.001:.08,distance(q,clamp(q,0.,1.)))); // what has just come in at the side: a streak goes on there
    if(max(f.r,max(f.g,f.b))>2e-4){
      vec3 a = vec3(1.), a2 = a;
      for(int k=0;k<8;k++) for(int j=1;j<4;j++) low(at(v+vec2(cos(float(k)*.7854),sin(float(k)*.7854))*float(j)*.022*D*uPx),a,a2);
      sum = max(sum,cap(f,here-a2));
    }
  }
  o = vec4(sqrt(sum),1.); }`;
/** Live viewfinder: one pass on the video frame with look, zebra and focus peaking. */
export const LIVE = `${HEAD}${LOOK}
uniform sampler2D uVid, uGlowT; uniform vec4 uCrop; uniform vec2 uPx; uniform vec3 uGain;
uniform float uMirror, uZebra, uPeak, uTime, uClean, uHold, uCopies; uniform vec2 uOut, uTiny; uniform vec4 uMove, uCopy[8]; uniform sampler2D uLight, uShift;
float Y(vec2 p){ return dot(texture(uVid,p).rgb, vec3(.3,.59,.11)); }
void main(){
  vec2 g = vec2(mix(v.x,1.-v.x,uMirror), v.y);
  vec2 p = uCrop.xy + g*uCrop.zw;
  float many = clamp(length(dFdx(p)/uPx)-1.,0.,1.)*.25; vec2 dx = dFdx(p)*many, dy = dFdy(p)*many; // several pixels of the camera under one of the screen
  vec3 c = toLin((texture(uVid,p-dx-dy).rgb+texture(uVid,p+dx-dy).rgb+texture(uVid,p-dx+dy).rgb+texture(uVid,p+dx+dy).rgb)*.25);
  vec3 m = vec3(0.); vec2 went = vec2(0.);
  if(uCopies>0.){ m = texelFetch(uShift,ivec2(0),0).rgb; went = (m.xy*2.-1.)*float(${REACH})*uTiny; } // all was found in an earlier frame
  if(uMove==vec4(0.,0.,1.,1.)) for(int i=0;i<int(uCopies);i++){ // small copies of the lamps, see mirror.ts: nothing there is brighter than the picture around. They go the other way than the picture
    vec2 at = uCopy[i].xy+went, r = uCopy[i].zw, q = (g-at)/r; float d = dot(q,q);
    if(d>=1.) continue;
    vec3 a = vec3(0.); float n = 0.;
    for(int k=0;k<8;k++){ vec2 e = vec2(cos(float(k)*.7854),sin(float(k)*.7854))*1.12; float w = 1./(dot(q-e,q-e)+.05); a += toLin(texture(uVid,uCrop.xy+(at+e*r)*uCrop.zw).rgb)*w; n += w; }
    c = mix(min(c,a/n), c, max(smoothstep(.75,1.,d), 1.-m.z));
  }
  if(uClean>0.){ // the light of a smeared lens, see without() in smear.ts
    vec3 f = texture(uLight,g).rgb; f *= f;
    float k = 1.-smoothstep(.93,1.,min(c.r,min(c.g,c.b)))*(1.-smoothstep(.1,.3,max(f.r,max(f.g,f.b))));
    c = max(c-f*k, c*.2);
  }
  c *= uGain;
  if(uFlash>0.) c = flash(c,g,0.);
  c += texture(uGlowT,p).rgb*uGlow;
  if(uVig>0.) c *= vignette(g);
  vec3 raw = c;
  c = roll(c, uRoll);
  vec3 e = clamp(toSrgb(c),0.,1.);
  e -= uHold*e*e*e*(1.-e); // the same line in FINAL
  if(uLook>0.) e = mix(e, lut(e), uLook);
  e = grain(e, g*uOut*.7+fract(uTime)*91.);
  if(uPeak>0.){
    vec2 d = uPx*1.2;
    float gx = Y(p+vec2(d.x,0.))-Y(p-vec2(d.x,0.)), gy = Y(p+vec2(0.,d.y))-Y(p-vec2(0.,d.y));
    float lap = abs(4.*Y(p)-Y(p+vec2(d.x,0.))-Y(p-vec2(d.x,0.))-Y(p+vec2(0.,d.y))-Y(p-vec2(0.,d.y)));
    e = mix(e, vec3(1.,.2,.16), smoothstep(.16,.26,length(vec2(gx,gy))*.6+lap*.8));
  }
  if(uZebra>0.){
    float y = dot(clamp(toSrgb(raw),0.,1.), vec3(.2126,.7152,.0722));
    if(y>=uZebra-.004) e = mix(e, vec3(step(.5, fract((gl_FragCoord.x+gl_FragCoord.y)/14.+uTime*.6))), .72);
  }
  o = vec4(e,1.);
}`;
/** Small copy of the video frame for the search of streaks: the plain average of what is under each pixel */
export const SHRINK = `${HEAD}
uniform sampler2D uVid; uniform vec2 uPx; uniform vec4 uCrop;
void main(){ vec3 s = vec3(0.); for(int j=0;j<4;j++) for(int i=0;i<4;i++) s += texture(uVid, uCrop.xy+(v+(vec2(i,j)-1.5)*.25*uPx)*uCrop.zw).rgb; o = vec4(s/16.,1.); }`;
/** Bright parts of the video frame for the live glow. */
export const LIVE_GLOW = `${HEAD}
uniform sampler2D uVid; uniform vec3 uGain;
void main(){ vec3 c = toLin(texture(uVid,v).rgb)*uGain; o = vec4(c*smoothstep(.55,.95,max(c.r,max(c.g,c.b))),1.); }`;
