uniform sampler2D uCloudMap;
uniform vec3 uSunDirection;
uniform float uOpacity;
uniform float uDayNightEnabled;

varying vec2 vUv;
varying vec3 vWorldNormal;

void main() {
  vec4 cloudSample = texture2D(uCloudMap, vUv);
  float cloudDensity = cloudSample.r * cloudSample.a;
  float ndotl = dot(normalize(vWorldNormal), normalize(uSunDirection));
  float dayLit = mix(1.0, smoothstep(-0.2, 0.25, ndotl), clamp(uDayNightEnabled, 0.0, 1.0));

  vec3 cloudColor = mix(vec3(0.08, 0.13, 0.22), vec3(0.88, 0.94, 1.0), dayLit);
  float alpha = cloudDensity * uOpacity * mix(0.20, 0.90, dayLit);
  gl_FragColor = vec4(cloudColor, alpha);
}
