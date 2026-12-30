import { copyFile, mkdir, rm } from 'node:fs/promises';
import { build } from 'esbuild';

await build({
  entryPoints: ['src/worker.js'],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  outfile: 'dist/server/index.js',
  minify: true,
});
const manifest = 'dist/.openai/hosting.json';
await rm(manifest, { force: true });
try {
  await mkdir('dist/.openai', { recursive: true });
  await copyFile('.openai/hosting.json', manifest);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  console.info('Worker built. Configure .openai/hosting.json before deploying to Sites.');
}
