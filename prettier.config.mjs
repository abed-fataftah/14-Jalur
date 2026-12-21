/** @type {import("prettier").Config & import("prettier-plugin-tailwindcss").PluginOptions} */
const prettierConfig = {
  plugins: ["prettier-plugin-tailwindcss"],
  // Tailwind 4 keeps its theme in CSS, so the class sorter reads it from here.
  tailwindStylesheet: "./src/app/globals.css",
};

export default prettierConfig;
