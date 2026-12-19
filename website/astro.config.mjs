import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

const docs = 'docs/latest';

export default defineConfig({
  site: 'https://newtjs.github.io',
  base: '/Newt',
  integrations: [
    starlight({
      title: 'Newt.js',
      description:
        'Desktop application framework for Linux x64, powered by the Gecko engine and Node.js.',
      logo: {
        src: './src/assets/logo.png',
        alt: 'Newt.js',
      },
      favicon: '/favicon.png',
      customCss: ['./src/styles/starlight.css'],
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/newtjs/Newt',
        },
      ],
      components: {
        ThemeProvider: './src/components/starlight/ThemeProvider.astro',
        ThemeSelect: './src/components/starlight/ThemeSelect.astro',
      },
      sidebar: [
        {
          label: 'Start here',
          items: [
            { slug: docs, label: 'Introduction' },
            { slug: `${docs}/getting-started`, label: 'Getting started' },
            { slug: `${docs}/installation`, label: 'Installation' },
            { slug: `${docs}/why-newt`, label: 'Why Newt.js?' },
            { slug: `${docs}/architecture`, label: 'Architecture' },
          ],
        },
        {
          label: 'API',
          items: [
            { slug: `${docs}/api`, label: 'API overview' },
            { slug: `${docs}/browser-window` },
            { slug: `${docs}/views`, label: 'View and WebContentsView' },
            { slug: `${docs}/web-contents` },
            { slug: `${docs}/sessions` },
            { slug: `${docs}/downloads` },
            { slug: `${docs}/permissions` },
            { slug: `${docs}/menus` },
            { slug: `${docs}/preload-context-bridge`, label: 'Preload and contextBridge' },
            { slug: `${docs}/ipc` },
            { slug: `${docs}/integrations`, label: 'Optional integrations' },
          ],
        },
        {
          label: 'Reference',
          items: [{ slug: `${docs}/limitations`, label: 'Limitations' }],
        },
      ],
      head: [
        {
          tag: 'meta',
          attrs: { name: 'theme-color', content: '#0a0a0a' },
        },
      ],
    }),
  ],
});
