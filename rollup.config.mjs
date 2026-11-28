import commonjs from "@rollup/plugin-commonjs";
import nodeResolve from "@rollup/plugin-node-resolve";
import terser from "@rollup/plugin-terser";
import typescript from "@rollup/plugin-typescript";

const isWatching = !!process.env.ROLLUP_WATCH;
const sdPlugin = "com.gtun.alarmdotcom.sdPlugin";

const plugins = () => [
	typescript({ noEmit: false, outDir: undefined }),
	nodeResolve({ browser: false, exportConditions: ["node"], preferBuiltins: true }),
	commonjs(),
];

/** @type {import('rollup').RollupOptions[]} */
export default [
	{
		input: "src/plugin.ts",
		output: { file: `${sdPlugin}/bin/plugin.js`, sourcemap: isWatching },
		plugins: [
			{
				name: "watch-externals",
				buildStart() {
					this.addWatchFile(`${sdPlugin}/manifest.json`);
				},
			},
			...plugins(),
			!isWatching && terser(),
			{
				name: "emit-module-package-file",
				generateBundle() {
					this.emitFile({ fileName: "package.json", source: `{ "type": "module" }`, type: "asset" });
				},
			},
		],
	},
	{
		// Command-line tool for testing your Alarm.com login outside Stream Deck.
		input: "src/cli.ts",
		output: { file: "dist/cli.mjs" },
		plugins: plugins(),
	},
];
