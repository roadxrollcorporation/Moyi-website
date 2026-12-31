// Générateur statique sans dépendance : src/pages/*.html + données -> dist/
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const src = join(root, 'src');
const dist = join(root, 'dist');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

const config = readJson(join(root, 'site.config.json'));
const materiel = readJson(join(src, 'data/materiel.json'));
const faqs = readJson(join(src, 'data/faq.json'));
const siteUrl = config.siteUrl.replace(/\/$/, '');
const phoneHref = `+33${config.phone.replace(/\D/g, '').replace(/^0/, '')}`;
// 01 99 00 xx xx : plage réservée par l'Arcep aux numéros fictifs
const isPlaceholderPhone = config.phone.startsWith('01 99 00');
const loc = config.location || {};
const locationLabel = [loc.city, loc.country].filter(Boolean).join(', ');

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const fill = (text) => text.replaceAll('{{brand}}', config.brand);
const stripTags = (html) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();

const iconPaths = {
  lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m11 12 9-9M16 7l3 3M14 9l2 2"/>',
  power: '<path d="M12 3v9"/><path d="M6.3 6.6a8 8 0 1 0 11.4 0"/>',
  send: '<path d="m21 3-9.5 18-2-8-8-2z"/><path d="m9.5 13 5-5"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  euro: '<path d="M18 6a7 7 0 1 0 0 12M4 10h9M4 14h9"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  wrench: '<path d="M14.5 6.5a4 4 0 0 0-5 5L4 17v3h3l5.5-5.5a4 4 0 0 0 5-5l-2.8 2.8-2.9-.7-.7-2.9z"/>',
  support: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="m5.6 5.6 3.5 3.5m5.8 5.8 3.5 3.5m0-12.8-3.5 3.5m-5.8 5.8-3.5 3.5"/>',
  scale: '<path d="M12 3v18M7 21h10M4 7h16M4 7l-3 6a3 3 0 0 0 6 0zM20 7l-3 6a3 3 0 0 0 6 0z"/>',
  health: '<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
  calc: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01"/>',
  building: '<path d="M4 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16M16 9h3a1 1 0 0 1 1 1v11M2 21h20M8 7h4M8 11h4M8 15h4"/>',
};

const icon = (name) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${iconPaths[name]}</svg>`;

const materielCards = () => `<ul class="cards cards-4">${materiel
  .map(
    (m) => `
  <li class="card hardware">
    ${icon('server')}
    <h3>${m.profil}</h3>
    <p class="machine">${m.machine}</p>
    <dl>
      <dt>Usage type</dt><dd>${m.usage}</dd>
      <dt>Utilisateurs simultanés</dt><dd>${m.utilisateurs}</dd>
      <dt>Points forts</dt><dd><ul>${m.points.map((p) => `<li>${p}</li>`).join('')}</ul></dd>
    </dl>
    <a class="button secondary" href="/devis-ia-local?config=${m.id}">Devis pour cette configuration<span class="sr-only"> : ${m.machine}</span></a>
  </li>`,
  )
  .join('')}
</ul>
<p class="note">Les nombres d’utilisateurs simultanés sont des ordres de grandeur indicatifs, et non des garanties. Ils dépendent du modèle choisi, de la taille des documents et du temps de réponse attendu : nous les vérifions par un test de charge avant toute recommandation.</p>`;

const materielOptions = () =>
  materiel.map((m) => `<option value="${m.id}">${escapeHtml(m.machine)}</option>`).join('');

const faqBlock = (name) =>
  `<div class="faq">${faqs[name]
    .map(({ q, a }) => `\n  <details><summary>${fill(q)}</summary><p>${fill(a)}</p></details>`)
    .join('')}\n</div>`;

const legalValue = (key, label) =>
  config.legal[key] ? escapeHtml(config.legal[key]) : `<mark class="todo">[À COMPLÉTER : ${label}]</mark>`;

function parsePage(file) {
  const raw = readFileSync(join(src, 'pages', file), 'utf8').replaceAll('\r\n', '\n');
  const match = raw.match(/^<!--\s*(\{[\s\S]*?\})\s*-->\n([\s\S]*)$/);
  if (!match) throw new Error(`${file} : en-tête JSON manquant`);
  const meta = JSON.parse(match[1]);
  for (const key of ['title', 'description']) meta[key] = fill(meta[key]);
  return { ...meta, slug: file.replace(/\.html$/, ''), template: match[2] };
}

function renderContent(page) {
  return page.template.replace(/\{\{([^}]+)\}\}/g, (token, expression) => {
    const [name, ...args] = expression.split(':');
    switch (name) {
      case 'brand': return escapeHtml(config.brand);
      case 'location': return escapeHtml(locationLabel);
      case 'email': return escapeHtml(config.email);
      case 'phone': return escapeHtml(config.phone);
      case 'phoneHref': return phoneHref;
      case 'icon': return icon(args[0]);
      case 'materiel': return materielCards();
      case 'materielOptions': return materielOptions();
      case 'faq': return faqBlock(args[0]);
      case 'legal': return legalValue(args[0], args.slice(1).join(':'));
      default: throw new Error(`${page.slug} : jeton inconnu ${token}`);
    }
  });
}

const pageUrl = (page) => (page.slug === 'index' ? `${siteUrl}/` : `${siteUrl}/${page.slug}`);

function jsonLd(page) {
  const orgId = `${siteUrl}/#organisation`;
  const contact = !isPlaceholderPhone ? { telephone: phoneHref } : {};
  const address = loc.city
    ? {
        '@type': 'PostalAddress',
        ...(config.legal.adresse && { streetAddress: config.legal.adresse }),
        addressLocality: loc.city,
        ...(loc.region && { addressRegion: loc.region }),
        addressCountry: loc.countryCode || 'FR',
      }
    : undefined;
  const country = { '@type': 'Country', name: loc.country || 'France' };
  const graph = [
    {
      '@type': 'Organization',
      '@id': orgId,
      name: config.brand,
      url: `${siteUrl}/`,
      logo: `${siteUrl}/assets/img/logo.png`,
      description: 'Vente, installation et personnalisation de serveurs d’IA locale en entreprise (IA-LOCAL).',
      areaServed: country,
      ...(address && { address }),
      ...contact,
    },
  ];
  if (['index', 'contact-ia-local'].includes(page.slug)) {
    graph.push({
      '@type': 'LocalBusiness',
      '@id': `${siteUrl}/#entreprise-locale`,
      name: config.brand,
      url: `${siteUrl}/`,
      image: `${siteUrl}/assets/img/og-image.png`,
      parentOrganization: { '@id': orgId },
      areaServed: country,
      ...(address && { address }),
      ...contact,
    });
  }
  if (page.service) {
    graph.push({
      '@type': 'Service',
      name: fill(page.service),
      provider: { '@id': orgId },
      areaServed: { '@type': 'Country', name: 'France' },
      url: pageUrl(page),
    });
  }
  if (page.faq) {
    graph.push({
      '@type': 'FAQPage',
      mainEntity: faqs[page.faq].map(({ q, a }) => ({
        '@type': 'Question',
        name: stripTags(fill(q)),
        acceptedAnswer: { '@type': 'Answer', text: stripTags(fill(a)) },
      })),
    });
  }
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');
}

const menu = [
  ['index', 'Accueil', '/'],
  ['ia-locale-entreprise', 'Solutions', '/ia-locale-entreprise'],
  ['serveur-ia-souverain', 'Matériel', '/serveur-ia-souverain'],
  ['ia-locale-secteurs', 'Secteurs', '/ia-locale-secteurs'],
  ['faq-ia-locale', 'FAQ', '/faq-ia-locale'],
  ['contact-ia-local', 'Contact', '/contact-ia-local'],
];

function layout(page, content, version) {
  const title = escapeHtml(page.title);
  const description = escapeHtml(page.description);
  const current = (slug) => (slug === page.slug ? ' aria-current="page"' : '');
  const brand = escapeHtml(config.brand);
  return `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
${page.noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${pageUrl(page)}">`}
<meta property="og:type" content="website">
<meta property="og:locale" content="fr_FR">
<meta property="og:site_name" content="${brand} – IA-LOCAL">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${pageUrl(page)}">
<meta property="og:image" content="${siteUrl}/assets/img/og-image.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="IA-LOCAL : l’IA d’entreprise installée dans vos locaux">
<meta name="twitter:card" content="summary_large_image">
<meta name="theme-color" content="#14447a">
<link rel="icon" href="/assets/img/favicon.svg" type="image/svg+xml">
<link rel="preload" href="/assets/fonts/source-sans-3-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/css/style.css?v=${version}">
<script src="/assets/js/main.js?v=${version}" defer></script>
<script type="application/ld+json">${jsonLd(page)}</script>
</head>
<body>
<a class="skip-link" href="#contenu">Aller au contenu</a>
<header class="site-header">
  <div class="container header-inner">
    <a class="logo" href="/">${brand} <span>IA-LOCAL</span></a>
    <button class="nav-toggle" type="button" aria-expanded="false" aria-controls="menu">Menu</button>
    <nav id="menu" aria-label="Menu principal">
      <ul>
        ${menu.map(([slug, label, href]) => `<li><a href="${href}"${current(slug)}>${label}</a></li>`).join('\n        ')}
        <li><a class="button" href="/devis-ia-local"${current('devis-ia-local')}>Demander un devis</a></li>
      </ul>
    </nav>
  </div>
</header>
<main id="contenu">
${content}
</main>
<footer class="site-footer">
  <div class="container footer-grid">
    <div>
      <p class="footer-title">${brand} – IA-LOCAL</p>
      <p>Serveurs d’IA locale installés chez vous, partout en France.</p>
      ${loc.city ? `<p>Basé à ${escapeHtml(locationLabel)}.</p>` : ''}
      <p>${escapeHtml(config.hostingMention)}</p>
    </div>
    <div>
      <p class="footer-title">Coordonnées</p>
      <p><a href="tel:${phoneHref}">${escapeHtml(config.phone)}</a><br>
      <a href="/contact-ia-local">Formulaire de contact</a></p>
    </div>
    <nav aria-label="Informations">
      <p class="footer-title">En savoir plus</p>
      <ul>
        <li><a href="/pourquoi-ia-local">Pourquoi IA-LOCAL</a></li>
        <li><a href="/a-propos-ia-local">À propos</a></li>
        <li><a href="/mentions-legales">Mentions légales</a></li>
        <li><a href="/confidentialite">Confidentialité</a></li>
        <li><a href="/cgv">CGV</a></li>
      </ul>
    </nav>
  </div>
</footer>
</body>
</html>
`;
}

function build() {
  rmSync(dist, { recursive: true, force: true });
  mkdirSync(dist, { recursive: true });
  cpSync(join(src, 'assets'), join(dist, 'assets'), { recursive: true });

  const version = createHash('sha256')
    .update(readFileSync(join(src, 'assets/css/style.css')))
    .update(readFileSync(join(src, 'assets/js/main.js')))
    .digest('hex')
    .slice(0, 8);

  const pages = readdirSync(join(src, 'pages')).filter((f) => f.endsWith('.html')).map(parsePage);
  for (const page of pages) {
    writeFileSync(join(dist, `${page.slug}.html`), layout(page, renderContent(page), version));
  }

  const urls = pages.filter((p) => !p.noindex).map((p) => `  <url><loc>${pageUrl(p)}</loc></url>`).sort();
  writeFileSync(
    join(dist, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`,
  );
  writeFileSync(join(dist, 'robots.txt'), `User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${siteUrl}/sitemap.xml\n`);
  return pages;
}

const pages = build();
console.log(`${pages.length} pages générées dans dist/`);
const missing = Object.entries(config.legal).filter(([, v]) => !v).map(([k]) => k);
if (isPlaceholderPhone) missing.push('phone (numéro fictif)');
if (missing.length) console.warn(`À compléter dans site.config.json avant mise en ligne : ${missing.join(', ')}`);
