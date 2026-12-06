// Entry point of the web app: hash router + sidebar state. Pages live in v3/ui/ (routes.js, app_ui.js).
import {pageFromHash, href} from './v3/ui/routes.js';
import {render} from './v3/ui/app_ui.js';

const $ = id => document.getElementById(id);
const TITLE = 'Homeostasis Simulator';

function show() {
  const page = pageFromHash(location.hash);
  if (location.hash !== href(page.id)) { history.replaceState(null, '', href(page.id)); }
  for (const a of $('nav').querySelectorAll('a')) {
    const on = a.getAttribute('href') === href(page.id);
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  }
  document.title = page.id === 'simulate' ? TITLE : `${page.title} · ${TITLE}`;
  render(page.id, $('page'));
}

window.addEventListener('hashchange', () => { window.scrollTo(0, 0); show(); });
show();
