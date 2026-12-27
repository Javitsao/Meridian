uniform sampler2D uDayMap;
uniform sampler2D uNightMap;
uniform vec3 uSunDirection;
uniform float uDayNightEnabled;

varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPosition;

void main() {
  vec3 normalDir = normalize(vWorldNormal);
  vec3 sunDir = normalize(uSunDirection);
  vec3 viewDir = normalize(cameraPosition - vWorldPosition);

  float ndotl = dot(normalDir, sunDir);
  float dayFactor = smoothstep(-0.15, 0.15, ndotl);

  // uDayMap and uNightMap are uploaded with SRGBColorSpace (GPU decodes sRGB -> linear).
  // Perform all lighting math in linear light space and encode back to sRGB on output.
  vec3 daySample = texture2D(uDayMap, vUv).rgb;
  vec3 nightSample = texture2D(uNightMap, vUv).rgb;

  // Estimate ocean mask in linear space (blue-dominant dark ocean vs land, deserts & snow)
  float maxRG = max(daySample.r, daySample.g);
  float blueDominance = daySample.b - maxRG * 1.12;
  float oceanMask = clamp(blueDominance * 22.0, 0.0, 1.0) * smoothstep(0.28, 0.05, daySample.r);

  // Sunlit hemisphere shading in linear space (keeps mid-latitude winter daytime bright & natural)
  float wrapDiffuse = max((ndotl + 0.16) / 1.16, 0.0);
  float diffuse = 0.08 + 1.06 * pow(wrapDiffuse, 0.72);
  vec3 dayColor = daySample * diffuse;

  // Solar specular sunglint across sunlit ocean surfaces (guard zero-length halfVec at antisolar point)
  vec3 halfVec = sunDir + viewDir;
  float halfLen = length(halfVec);
  vec3 halfDir = halfLen > 1e-4 ? halfVec / halfLen : normalDir;
  float specBase = clamp(dot(normalDir, halfDir), 0.0, 1.0);
  float oceanSpecTight = pow(specBase, 56.0) * 0.28;
  float oceanSpecBroad = pow(specBase, 14.0) * 0.05;
  float sunlitGate = smoothstep(-0.02, 0.22, ndotl);
  dayColor += vec3(0.95, 0.92, 0.85) * (oceanSpecTight + oceanSpecBroad) * oceanMask * sunlitGate;

  // Rayleigh horizon scattering on sunlit limb (clamp base against FP32 dot overshoot)
  float limbBase = clamp(1.0 - max(dot(normalDir, viewDir), 0.0), 0.0, 1.0);
  float limb = pow(limbBase, 3.0);
  dayColor += vec3(0.04, 0.18, 0.54) * limb * max(ndotl + 0.25, 0.0) * 0.6;

  // Night hemisphere moonlit earthshine (linear space) + glowing city lights
  vec3 nightAmbient = daySample * vec3(0.016, 0.026, 0.052);
  vec3 nightColor = nightAmbient + nightSample * 1.55;
  nightColor += vec3(0.008, 0.024, 0.06) * pow(limbBase, 4.0) * 0.5;

  // Delicate warm amber sunset/sunrise twilight band centered on the solar terminator (ndotl ~= 0).
  // Use squaring rather than pow(signed, 2.0) because GLSL ES pow(x, y) is UB for x < 0.
  float terminatorDist = ndotl / 0.105;
  float twilightBand = exp(-(terminatorDist * terminatorDist));
  vec3 twilightGlow = vec3(0.85, 0.22, 0.03) * twilightBand * (0.05 + 0.08 * limb);

  vec3 physicalLinear = mix(nightColor, dayColor, dayFactor) + twilightGlow;

  // Optional uniform daylight mode (disables dark night hemisphere & sunset terminator)
  vec3 daylightLinear = daySample * (0.86 + 0.18 * (0.5 + 0.5 * ndotl)) +
    vec3(0.03, 0.14, 0.44) * limb * 0.45;

  vec3 finalLinear = mix(daylightLinear, physicalLinear, clamp(uDayNightEnabled, 0.0, 1.0));

  // Encode linear light back to sRGB for display (ShaderMaterial + CopyShader do not auto-encode)
  vec3 finalSrgb = pow(max(finalLinear, vec3(0.0)), vec3(1.0 / 2.2));
  gl_FragColor = vec4(finalSrgb, 1.0);
}
