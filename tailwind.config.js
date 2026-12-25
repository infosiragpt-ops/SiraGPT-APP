/** @type {import('tailwindcss').Config} */
const tailwindColors = require("tailwindcss/colors")

// Monochrome identity: every decorative hue resolves to the neutral grey
// ramp shade-for-shade (emerald-500 → neutral-500, sky-50 → neutral-50…), so
// hundreds of hardcoded utility classes follow the black & white system
// without touching each component and light/dark contrast is preserved.
// `red` and `rose` stay chromatic: they carry one meaning — errors and
// irreversible actions.
const MONOCHROME_PALETTES = [
  "emerald", "green", "lime", "teal", "cyan", "sky", "blue", "indigo",
  "violet", "purple", "fuchsia", "pink", "amber", "yellow", "orange",
  "slate", "gray", "zinc", "stone",
]
const monochromePalettes = Object.fromEntries(
  MONOCHROME_PALETTES.map((name) => [name, tailwindColors.neutral]),
)

// The typography plugin excludes `.not-prose` in each of its rules, with
// `:not(:where([class~="not-prose"],[class~="not-prose"] *))`. The app never
// uses that class, and to check it Safari walks up from every element of an
// answer for every rule: with formulas on the page, one restyle took 8-10 s
// instead of 1-2 s. The rules are the same without it (its specificity is 0).
const proseTypography = require("@tailwindcss/typography")()
const NOT_PROSE_EXCLUSION = /:not\(:where\(\[class~="not-prose"\],\s*\[class~="not-prose"\] \*\)\)/g
const withoutNotProse = (rules) => {
  if (typeof rules === "string") return rules.replace(NOT_PROSE_EXCLUSION, "")
  if (Array.isArray(rules)) return rules.map(withoutNotProse)
  if (!rules || typeof rules !== "object") return rules
  return Object.fromEntries(Object.entries(rules).map(
    ([selector, value]) => [withoutNotProse(selector), withoutNotProse(value)],
  ))
}
const typography = {
  ...proseTypography,
  handler: (api) => proseTypography.handler({
    ...api,
    addComponents: (rules, options) => api.addComponents(withoutNotProse(rules), options),
    addVariant: (name, selector) => api.addVariant(name, withoutNotProse(selector)),
  }),
}

module.exports = {
  darkMode: ["class"],
  content: [
    "./pages/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./app/**/*.{ts,tsx}",
    "./src/**/*.{ts,tsx}",
    "*.{js,ts,jsx,tsx,mdx}",
  ],
  prefix: "",
  theme: {
    container: {
      center: true,
      padding: "2rem",
      screens: {
        "2xl": "1400px",
      },
    },
    extend: {
      // Every step exists. Tailwind only knows multiples of 5, and a class such
      // as `bg-white/72` made no style at all: menus and cards with no
      // background, text without its colour.
      opacity: Object.fromEntries(Array.from({ length: 101 }, (_, step) => [step, String(step / 100)])),
      colors: {
        ...monochromePalettes,
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        sidebar: {
          DEFAULT: "hsl(var(--sidebar-background))",
          foreground: "hsl(var(--sidebar-foreground))",
          primary: "hsl(var(--sidebar-primary))",
          "primary-foreground": "hsl(var(--sidebar-primary-foreground))",
          accent: "hsl(var(--sidebar-accent))",
          "accent-foreground": "hsl(var(--sidebar-accent-foreground))",
          border: "hsl(var(--sidebar-border))",
          ring: "hsl(var(--sidebar-ring))",
        },
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" },
        },
        "fade-out": {
          from: { opacity: "1" },
          to: { opacity: "0" },
        },
        "slide-in-from-top": {
          from: { transform: "translateY(-100%)" },
          to: { transform: "translateY(0)" },
        },
        "slide-in-from-bottom": {
          from: { transform: "translateY(100%)" },
          to: { transform: "translateY(0)" },
        },
        "slide-in-from-left": {
          from: { transform: "translateX(-100%)" },
          to: { transform: "translateX(0)" },
        },
        "slide-in-from-right": {
          from: { transform: "translateX(100%)" },
          to: { transform: "translateX(0)" },
        },
        "zoom-in": {
          from: { transform: "scale(0.95)" },
          to: { transform: "scale(1)" },
        },
        "zoom-out": {
          from: { transform: "scale(1)" },
          to: { transform: "scale(0.95)" },
        },
        "subtle-pulse": {
          "0%, 100%": { opacity: 1 },
          "50%": { opacity: 0 },
        },
        "wave": {
          "0%, 100%": { transform: "translateY(0)" },
          "50%": { transform: "translateY(-5px)" },
        },
        'heartbeat': {
          '0%': { transform: 'scale(1)' },
          '50%': { transform: 'scale(1.2)' },
          '100%': { transform: 'scale(1)' },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "fade-in": "fade-in 0.2s ease-out",
        "fade-out": "fade-out 0.2s ease-out",
        "slide-in-from-top": "slide-in-from-top 0.2s ease-out",
        "slide-in-from-bottom": "slide-in-from-bottom 0.2s ease-out",
        "slide-in-from-left": "slide-in-from-left 0.2s ease-out",
        "slide-in-from-right": "slide-in-from-right 0.2s ease-out",
        "zoom-in": "zoom-in 0.2s ease-out",
        "zoom-out": "zoom-out 0.2s ease-out",
        "subtle-pulse": "subtle-pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite",
        "wave": "wave 1.5s ease-in-out infinite",
        'heartbeat': 'heartbeat 1s ease-in-out infinite',
      },
      fontFamily: {
        sans: ["var(--font-sans)", "Geist", "-apple-system", "BlinkMacSystemFont", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"],
        mono: ["var(--font-mono)", "Geist Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
        serif: ["var(--font-serif)", "Georgia", "serif"],
      },
      fontSize: {
        xs: ["0.75rem", { lineHeight: "1rem" }],
        sm: ["0.875rem", { lineHeight: "1.25rem" }],
        base: ["1rem", { lineHeight: "1.75rem" }],
        lg: ["1.125rem", { lineHeight: "1.75rem" }],
        xl: ["1.25rem", { lineHeight: "1.75rem" }],
        "2xl": ["1.5rem", { lineHeight: "2rem" }],
        "3xl": ["1.875rem", { lineHeight: "2.25rem" }],
        "4xl": ["2.25rem", { lineHeight: "2.5rem" }],
        "5xl": ["3rem", { lineHeight: "1" }],
        "6xl": ["3.75rem", { lineHeight: "1" }],
      },
      // Layered monochrome depth (hairline + ambient), defined per theme in
      // globals.css so dark mode gets a light hairline instead of a
      // shadow that would vanish on black.
      boxShadow: {
        xs: "var(--shadow-xs)",
        sm: "var(--shadow-sm)",
        DEFAULT: "var(--shadow-sm)",
        md: "var(--shadow-md)",
        lg: "var(--shadow-lg)",
        xl: "var(--shadow-xl)",
        "2xl": "var(--shadow-xl)",
        hairline: "var(--shadow-hairline)",
      },
      spacing: {
        18: "4.5rem",
        88: "22rem",
        128: "32rem",
      },
      maxWidth: {
        "8xl": "88rem",
        "9xl": "96rem",
      },
      zIndex: {
        60: "60",
        70: "70",
        80: "80",
        90: "90",
        100: "100",
      },
      // Premium motion keywords — `transitionTimingFunction.smooth` →
      // `ease-smooth` Tailwind class. Maps to the same cubic-bezier
      // surfaced via `--ease-out-smooth` in globals.css so JS-driven
      // animations (framer-motion) stay in sync with the CSS curves.
      transitionTimingFunction: {
        smooth: "var(--ease-out-smooth, cubic-bezier(0.22, 1, 0.36, 1))",
        soft: "var(--ease-out-soft, cubic-bezier(0.16, 1, 0.3, 1))",
      },
      transitionDuration: {
        fast: "var(--duration-fast, 150ms)",
        base: "var(--duration-base, 220ms)",
        slow: "var(--duration-slow, 320ms)",
      },
    },
  },
  plugins: [require("tailwindcss-animate"),
  typography,
  require('tailwind-scrollbar'),
  ],
}
