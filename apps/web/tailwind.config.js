/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      fontFamily: {
        mono: ['"JetBrains Mono"', '"IBM Plex Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      },
      colors: {
        hud: {
          bg: '#020617',
          panel: 'rgba(2, 6, 23, 0.82)',
          border: 'rgba(56, 189, 248, 0.28)',
          accent: '#38bdf8',
          amber: '#f59e0b',
          alert: '#ef4444',
        },
      },
    },
  },
  plugins: [],
};
