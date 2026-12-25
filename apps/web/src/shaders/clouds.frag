uniform sampler2D uCloudMap;
uniform vec3 uSunDirection;
uniform float uOpacity;

varying vec2 vUv;
varying vec3 vWorldNormal;

void main() {
  float cloudDensity = texture2D(uCloudMap, vUv).r;
  float ndotl = dot(normalize(vWorldNormal), normalize(uSunDirection));
  float dayLit = smoothstep(-0.2, 0.25, ndotl);

  vec3 cloudColor = mix(vec3(0.05, 0.09, 0.16), vec3(0.86, 0.93, 0.99), dayLit);
  float alpha = cloudDensity * uOpacity * mix(0.16, 0.92, dayLit);
  gl_FragColor = vec4(cloudColor, alpha);
}
