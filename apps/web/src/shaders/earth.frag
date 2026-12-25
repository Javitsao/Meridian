uniform sampler2D uDayMap;
uniform sampler2D uNightMap;
uniform vec3 uSunDirection;

varying vec2 vUv;
varying vec3 vWorldNormal;
varying vec3 vWorldPosition;

void main() {
  vec3 normalDir = normalize(vWorldNormal);
  vec3 sunDir = normalize(uSunDirection);
  vec3 viewDir = normalize(cameraPosition - vWorldPosition);

  float ndotl = dot(normalDir, sunDir);
  float dayFactor = smoothstep(-0.15, 0.15, ndotl);

  vec3 daySample = texture2D(uDayMap, vUv).rgb;
  vec3 nightSample = texture2D(uNightMap, vUv).rgb;

  // Sunlit hemisphere shading with gentle terminator falloff
  float diffuse = 0.24 + 0.86 * max(ndotl, 0.0);
  vec3 dayColor = daySample * diffuse;

  // Subtle Rayleigh horizon tint on sunlit limb (clamp base against FP32 dot overshoot)
  float limbBase = clamp(1.0 - max(dot(normalDir, viewDir), 0.0), 0.0, 1.0);
  float limb = pow(limbBase, 3.0);
  dayColor += vec3(0.08, 0.28, 0.5) * limb * max(ndotl + 0.2, 0.0) * 0.45;

  // Night hemisphere earthshine + warm glowing city lights
  vec3 nightAmbient = daySample * vec3(0.04, 0.06, 0.11);
  vec3 nightColor = nightAmbient + nightSample * 1.4;

  // Warm amber atmospheric scattering band centered on the terminator (ndotl ~= 0).
  // Use squaring rather than pow(signed, 2.0) because GLSL ES pow(x, y) is UB for x < 0.
  float terminatorDist = ndotl / 0.13;
  float twilightBand = exp(-(terminatorDist * terminatorDist));
  vec3 twilightGlow = vec3(0.96, 0.42, 0.14) * twilightBand * 0.3;

  vec3 finalColor = mix(nightColor, dayColor, dayFactor) + twilightGlow;
  gl_FragColor = vec4(finalColor, 1.0);
}
