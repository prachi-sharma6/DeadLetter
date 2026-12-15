import { createRequire } from 'node:module';
import path from 'node:path';
import type { Express } from 'express';

const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>DeadLetter API reference</title>
    <link rel="stylesheet" href="/docs/api/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="/docs/api/swagger-ui-bundle.js"></script>
    <script src="/docs/api/init.js"></script>
  </body>
</html>`;

// A file, not an inline script, so the Content-Security-Policy can keep `script-src 'self'`.
const INIT = `window.ui = SwaggerUIBundle({
  url: '/v1/openapi.json',
  dom_id: '#swagger-ui',
  deepLinking: true,
  defaultModelsExpandDepth: 0,
});`;

/** Interactive API reference at /docs/api, served from our own origin (Swagger UI assets from node_modules). */
export function mountApiDocs(app: Express) {
  const dir = path.dirname(createRequire(import.meta.url).resolve('swagger-ui-dist/package.json'));
  const cache = { maxAge: '1d' };
  app.get('/docs/api', (_req, res) => {
    res.type('html').setHeader('cache-control', 'no-cache').send(PAGE);
  });
  app.get('/docs/api/init.js', (_req, res) => {
    res.type('js').setHeader('cache-control', 'no-cache').send(INIT);
  });
  for (const file of ['swagger-ui.css', 'swagger-ui-bundle.js']) {
    app.get(`/docs/api/${file}`, (_req, res) => res.sendFile(path.join(dir, file), cache));
  }
}
