/// <reference types="vite/client" />

interface MeridianAvailableTextures {
  day: boolean | string;
  night: boolean | string;
  clouds: boolean | string;
}

declare const __MERIDIAN_TEXTURES__: MeridianAvailableTextures | undefined;
