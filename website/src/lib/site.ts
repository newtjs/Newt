export const BASE = import.meta.env.BASE_URL.replace(/\/$/, '');

export function href(path: string): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  return `${BASE}${normalized}`;
}

export const external = {
  github: 'https://github.com/newtjs/Newt',
  npm: 'https://www.npmjs.com/package/@newtjs/newt',
  runtime: 'https://github.com/newtjs/Newt-Runtime',
  releases: 'https://github.com/newtjs/Newt/releases',
  license: 'https://github.com/newtjs/Newt/blob/main/LICENSE',
  guide: 'https://github.com/newtjs/Newt/blob/main/packages/newt/GUIDE.md',
};

export const docs = {
  home: href('/docs/latest/'),
  gettingStarted: href('/docs/latest/getting-started/'),
  installation: href('/docs/latest/installation/'),
  why: href('/docs/latest/why-newt/'),
  architecture: href('/docs/latest/architecture/'),
  api: href('/docs/latest/api/'),
  browserWindow: href('/docs/latest/browser-window/'),
  views: href('/docs/latest/views/'),
  webContents: href('/docs/latest/web-contents/'),
  sessions: href('/docs/latest/sessions/'),
  downloads: href('/docs/latest/downloads/'),
  permissions: href('/docs/latest/permissions/'),
  menus: href('/docs/latest/menus/'),
  preload: href('/docs/latest/preload-context-bridge/'),
  ipc: href('/docs/latest/ipc/'),
  integrations: href('/docs/latest/integrations/'),
  limitations: href('/docs/latest/limitations/'),
};
