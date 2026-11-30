// ============================================================================
// shaders.js —— GLSL 源码（供 three.js ShaderMaterial 使用）
// 猪皮肤：泥/粉混合 + 半球光照 + 高光 + 泥痕下淌
// unlit4：顶点色带 alpha 的无光照材质（水流 / 水花）
// ============================================================================
(function () {
  'use strict';

  // ---- 小猪 -----------------------------------------------------------------
  var PIG_VS = [
    'attribute vec2 aOcta;',   // 泥遮罩 UV（局部方向 octa 映射，装载时预生成）
    'varying vec3 vNrmW;',
    'varying vec3 vWorld;',
    'varying vec3 vLocal;',
    'varying vec2 vOcta;',
    'varying vec2 vUv;',
    'void main() {',
    '  vLocal = position;',
    '  vOcta = aOcta;',
    '  vUv = uv;',
    '  vNrmW = normalize(mat3(modelMatrix) * normal);',
    '  vec4 wp = modelMatrix * vec4(position, 1.0);',
    '  vWorld = wp.xyz;',
    '  gl_Position = projectionMatrix * viewMatrix * wp;',
    '}'
  ].join('\n');

  var PIG_FS = [
    'precision highp float;',
    'varying vec3 vNrmW;',
    'varying vec3 vWorld;',
    'varying vec3 vLocal;',
    'varying vec2 vOcta;',
    'varying vec2 vUv;',
    'uniform sampler2D uMud;',   // 泥遮罩（八面体映射，LUMINANCE）
    'uniform sampler2D uSkin;',  // 真猪贴图（扫描件 baseColor）
    'uniform vec3 uLightDir;',   // 世界空间主光方向（指向光源）
    'uniform vec3 uEyeWorld;',   // 相机世界坐标
    'uniform vec4 uHit;',        // xyz=水柱命中点（局部坐标），w=命中强度',
    'uniform vec3 uCenter;',     // 几何包围盒中心（泥方向键的参考原点，与 aOcta 一致）',
    '',
    '// 八面体映射：方向 → [0,1]^2（现由 VS 预计算，FS 仅留工具函数给 drip 采样）',
    'vec2 octa(vec3 d) {',
    '  d /= (abs(d.x) + abs(d.y) + abs(d.z));',
    '  if (d.z < 0.0) {',
    '    d.xy = (1.0 - abs(d.yx)) * vec2(d.x >= 0.0 ? 1.0 : -1.0, d.y >= 0.0 ? 1.0 : -1.0);',
    '  }',
    '  return d.xy * 0.5 + 0.5;',
    '}',
    '',
    '// 3D 值噪声（hash 基于分数正弦，视觉用途）',
    'float hash3(vec3 p) {',
    '  return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453);',
    '}',
    'float vnoise(vec3 p) {',
    '  vec3 i = floor(p), f = fract(p);',
    '  f = f * f * (3.0 - 2.0 * f);',
    '  float n000 = hash3(i), n100 = hash3(i + vec3(1,0,0));',
    '  float n010 = hash3(i + vec3(0,1,0)), n110 = hash3(i + vec3(1,1,0));',
    '  float n001 = hash3(i + vec3(0,0,1)), n101 = hash3(i + vec3(1,0,1));',
    '  float n011 = hash3(i + vec3(0,1,1)), n111 = hash3(i + vec3(1,1,1));',
    '  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),',
    '             mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);',
    '}',
    '',
    'void main() {',
    '  vec3 N = normalize(vNrmW);',
    '  vec3 V = normalize(uEyeWorld - vWorld);',
    '  vec3 L = normalize(uLightDir);',
    '',
    '  // 泥量：查预计算的 octa UV；边缘噪声扰动（泥块边缘不规则）',
    '  float mud = texture2D(uMud, vOcta).r;',
    '  float edgeNoise = vnoise(normalize(vLocal) * 9.0 + 3.0) - 0.5;',
    '  float m = smoothstep(0.12, 0.60, mud + edgeNoise * 0.35);',
    '',
    '  // 泥痕下淌：上方有泥的地方，沿竖直方向拉出条状残泥（参考视频里泥边往下滴）',
    '  vec3 rel = vLocal - uCenter;',
    '  vec3 dirUp = normalize(rel + vec3(0.0, 1.0, 0.0) * 0.30);',
    '  float mudUp = texture2D(uMud, octa(dirUp)).r;',
    '  float streak = vnoise(vec3(vLocal.x * 26.0, vLocal.y * 5.0, vLocal.z * 26.0));',
    '  float drip = smoothstep(0.45, 0.85, mudUp) * smoothstep(0.52, 0.78, streak);',
    '  drip *= smoothstep(0.0, 0.18, mud);',   // 当前点冲干净时淌痕也消失
    '  m = max(m, drip * 0.9);',
    '',
    '  // 皮肤：真猪贴图（扫描件自带照片级皮肤/眼睛/蹄）；泥：深棕带颗粒',
    '  vec3 skin = texture2D(uSkin, vUv).rgb;',
    '  vec3 mudCol = vec3(0.32, 0.22, 0.14);',
    '  mudCol *= 0.75 + 0.40 * vnoise(vLocal * 18.0);',
    '  vec3 albedo = mix(skin, mudCol, m);',
    '',
    '  // 半球环境光 + 漫反射 + 高光（湿泥/湿皮肤都有高光，泥的高光弱一些）',
    '  float hemi = 0.5 + 0.5 * N.y;',
    '  vec3 amb = mix(vec3(0.34, 0.36, 0.42), vec3(0.55, 0.59, 0.65), hemi);',
    '  float diff = max(dot(N, L), 0.0);',
    '  vec3 H = normalize(L + V);',
    '  float specPow = mix(48.0, 18.0, m);',
    '  float spec = pow(max(dot(N, H), 0.0), specPow) * mix(0.55, 0.12, m);',
    '  float rim = pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.12;',
    '',
    '  // 水柱命中处的湿润提亮',
    '  float wet = 0.0;',
    '  if (uHit.w > 0.0) {',
    '    float d = distance(vLocal, uHit.xyz);',
    '    wet = uHit.w * smoothstep(0.55, 0.0, d);',
    '  }',
    '',
    '  vec3 col = albedo * (amb + vec3(1.0, 0.97, 0.92) * diff * 0.62) + spec + rim;',
    '  col += wet * vec3(0.08, 0.10, 0.12);',
    '  col = clamp(col, 0.0, 1.0);',
    '  col = pow(col, vec3(0.92));',
    '  gl_FragColor = vec4(col, 1.0);',
    '}'
  ].join('\n');

  // ---- 无光照顶点色（水流 / 水花） --------------------------------------------
  var UNLIT_VS = [
    'attribute vec4 aColor;',
    'varying vec4 vColor;',
    'void main() {',
    '  vColor = aColor;',
    '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
    '}'
  ].join('\n');

  var UNLIT_FS = [
    'precision highp float;',
    'varying vec4 vColor;',
    'void main() { gl_FragColor = vColor; }'
  ].join('\n');

  window.PWShaders = {
    pigVS: PIG_VS, pigFS: PIG_FS,
    unlitVS: UNLIT_VS, unlitFS: UNLIT_FS
  };
})();
