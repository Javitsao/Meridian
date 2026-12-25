/// <reference types="vite/client" />

interface MeridianAvailableTextures {
  day: boolean;
  night: boolean;
  clouds: boolean;
}

declare const __MERIDIAN_TEXTURES__: MeridianAvailableTextures | undefined;
