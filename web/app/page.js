import { metadata as home } from './support/page.js';

// The site's main page is the public home page: the same page as /support (no sign-in). The staff console's dashboard
// is at /dashboard. The layout's title template does not apply on its own level, so the title is given in full here.
export { default } from './support/page.js';

export const metadata = { ...home, title: { absolute: 'Tiffany Designs · Home furniture and customer care' } };
