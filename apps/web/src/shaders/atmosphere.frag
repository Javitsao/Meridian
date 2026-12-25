uniform vec3 uSunDirection;
uniform vec3 uGlowColor;
uniform float uFresnelPower;

varying vec3 vWorldNormal;
varying vec3 vWorldPosition;

void main() {
  // BackSide atmosphere shell: inward normal faces the camera
  vec3 normalDir = normalize(vWorldNormal);
  vec3 viewDir = normalize(cameraPosition - vWorldPosition);
  vec3 sunDir = normalize(uSunDirection);

  float ndotv = max(dot(-normalDir, viewDir), 0.0);
  float fresnelBase = clamp(1.0 - ndotv, 0.0, 1.0);
  float fresnel = pow(fresnelBase, uFresnelPower);
  // Smooth outer edge falloff to prevent hard clipping at r = 1.025 * R
  float outerFeather = smoothstep(0.0, 0.22, ndotv);

  // Stronger glow on sunlit hemisphere, faint aerospace rim on night hemisphere
  float sunMask = mix(0.28, 1.0, smoothstep(-0.35, 0.35, dot(normalDir, sunDir)));
  float intensity = fresnel * outerFeather * sunMask * 1.2;

  gl_FragColor = vec4(uGlowColor * intensity, intensity);
}
