import { build } from 'esbuild';
await build({ entryPoints: ['web/vault-client.js'], outfile: 'dist/web/vault-client.js',
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022',
  define: { global: 'globalThis' }, minify: true });
