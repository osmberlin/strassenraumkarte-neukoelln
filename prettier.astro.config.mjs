// Only for `.astro` files, which `bun fmt` cannot format. Everything else: `[fmt]` in `bunfig.toml`.
/** @type {import("prettier").Config} */
export default {
  semi: false,
  singleQuote: true,
  printWidth: 100,
  plugins: [
    'prettier-plugin-astro',
    'prettier-plugin-organize-imports',
    'prettier-plugin-tailwindcss',
  ],
  tailwindFunctions: ['clsx', 'twMerge', 'twJoin'],
  tailwindAttributes: ['class:list', 'sectionClasses'],
}
