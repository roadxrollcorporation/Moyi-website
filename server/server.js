// Service de formulaire minimal. En production, Nginx sert dist/ et relaie /api/ ici.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(root, 'site.config.json'), 'utf8'));
const MAX_BODY = 20_000;

// En-têtes de sécurité appliqués à toutes les réponses (mêmes règles que deploy/nginx.conf).
// 'unsafe-inline' dans script-src est nécessaire pour les blocs JSON-LD (données,
// le site ne contient pas de JavaScript inline exécutable).
const securityHeaders = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

const common = {
  nom: { label: 'Nom', required: true, max: 100 },
  email: { label: 'E-mail', required: true, max: 150, pattern: /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/ },
};
const consent = { consentement: { label: 'Consentement', required: true, max: 3 } };
const phone = { label: 'Téléphone', max: 30, pattern: /^\+?[\d\s().-]{8,}$/ };

const forms = {
  contact: {
    subject: 'Contact',
    fields: {
      ...common,
      telephone: phone,
      message: { label: 'Message', required: true, max: 3000, multiline: true },
      ...consent,
    },
  },
  devis: {
    subject: 'Demande de devis',
    fields: {
      ...common,
      societe: { label: 'Société', required: true, max: 150 },
      telephone: { ...phone, required: true },
      secteur: { label: 'Secteur', required: true, max: 50 },
      utilisateurs: { label: 'Utilisateurs simultanés', required: true, max: 50 },
      acces: { label: 'Personnes ayant accès', required: true, max: 50 },
      usage: { label: 'Usage', required: true, max: 100, list: true },
      confidentialite: { label: 'Contrainte de confidentialité', required: true, max: 100 },
      materiel: { label: 'Matériel en place', max: 50 },
      volume: { label: 'Volume d’usage', max: 50 },
      configuration: { label: 'Configuration', max: 50 },
      budget: { label: 'Budget', max: 50 },
      delai: { label: 'Délai', max: 50 },
      message: { label: 'Message', max: 3000, multiline: true },
      ...consent,
    },
  },
};

function validate(form, params) {
  const data = {};
  const errors = [];
  for (const [name, rule] of Object.entries(forms[form].fields)) {
    let value = (rule.list ? params.getAll(name).join(', ') : (params.get(name) ?? '')).trim();
    if (!rule.multiline) value = value.replace(/[\r\n\t]+/g, ' ');
    if (!value) {
      if (rule.required) errors.push(`${rule.label} : champ obligatoire.`);
    } else if (value.length > rule.max) {
      errors.push(`${rule.label} : ${rule.max} caractères maximum.`);
    } else if (rule.pattern && !rule.pattern.test(value)) {
      errors.push(`${rule.label} : format non valide.`);
    }
    data[name] = value;
  }
  return { data, errors };
}

function createLimiter({ max, windowMs }) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    if (hits.size > 10_000) {
      for (const [k, times] of hits) if (now - times.at(-1) > windowMs) hits.delete(k);
    }
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= max) return false;
    hits.set(key, [...recent, now]);
    return true;
  };
}

// File de sortie e-mails : si l'envoi échoue, l'e-mail est mis en attente
// puis réessayé (au démarrage, puis toutes les OUTBOX_INTERVAL_MS, défaut 30 s)
// jusqu'à succès. Chaque état (en attente / envoyé, essais, dernier échec) est
// consigné dans data/outbox.jsonl — voir la commande `node server/server.js status`.
let outboxChain = Promise.resolve();
function withOutbox(dataDir, task) {
  const run = outboxChain.then(() => task(dataDir));
  outboxChain = run.catch(() => {});
  return run;
}

async function readOutbox(dataDir) {
  const raw = await readFile(join(dataDir, 'outbox.jsonl'), 'utf8').catch(() => '');
  return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function writeOutbox(dataDir, entries) {
  return writeFile(join(dataDir, 'outbox.jsonl'), `${entries.map((entry) => JSON.stringify(entry)).join('\n')}\n`, { mode: 0o600 });
}

let outboxSeq = 0;
function enqueueMail(dataDir, form, mail, note) {
  return withOutbox(dataDir, async (dir) => {
    const entries = await readOutbox(dir);
    entries.push({
      id: `${form}-${Date.now()}-${++outboxSeq}`,
      form,
      status: 'pending',
      attempts: 0,
      enqueuedAt: new Date().toISOString(),
      lastAttempt: null,
      lastError: note ?? null,
      mail,
    });
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeOutbox(dir, entries);
  });
}

async function flushOutbox(dataDir, sendMail) {
  if (!sendMail) return 0;
  return withOutbox(dataDir, async (dir) => {
    const entries = await readOutbox(dir);
    const pending = entries.filter((entry) => entry.status === 'pending');
    if (!pending.length) return 0;
    for (const entry of pending) {
      entry.attempts += 1;
      entry.lastAttempt = new Date().toISOString();
      try {
        await sendMail(entry.mail);
        entry.status = 'sent';
        entry.sentAt = entry.lastAttempt;
        entry.lastError = null;
        console.log(`E-mail envoyé : ${entry.mail.subject} (après ${entry.attempts} essai${entry.attempts > 1 ? 's' : ''}).`);
      } catch (error) {
        entry.lastError = error.code || error.name || 'erreur inconnue';
        console.error(`Envoi toujours en attente : ${entry.mail.subject} — ${entry.lastError}`);
      }
    }
    await writeOutbox(dir, entries);
    return pending.filter((entry) => entry.status === 'sent').length;
  });
}

async function createMailer(env) {
  if (!env.SMTP_HOST) return null;
  const { default: nodemailer } = await import('nodemailer');
  const secure = env.SMTP_SECURE === 'true';
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT || 587),
    secure,
    requireTLS: !secure && env.SMTP_ALLOW_PLAINTEXT !== 'true',
    ignoreTLS: env.SMTP_ALLOW_PLAINTEXT === 'true',
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,
    connectionTimeout: 10_000,
    socketTimeout: 15_000,
  });
  return (mail) => transport.sendMail(mail);
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on('end', () =>
      size > MAX_BODY ? reject(new Error('too-large')) : resolveBody(Buffer.concat(chunks).toString('utf8')),
    );
    req.on('error', reject);
  });
}

// Signature Stripe (en-tête « Stripe-Signature » : t=<horodatage>, v1=<HMAC-SHA256 « <t>.<corps> »>).
function verifyStripeSignature(payload, header, secret) {
  if (typeof header !== 'string' || !secret) return false;
  const parts = {};
  for (const part of header.split(',')) {
    const index = part.indexOf('=');
    if (index > 0) parts[part.slice(0, index).trim()] = part.slice(index + 1).trim();
  }
  const timestamp = parts.t;
  const signature = parts.v1;
  if (!timestamp || !signature) return false;
  const age = Math.abs(Date.now() - Number(timestamp) * 1000); // rejette les rejeux après 5 minutes
  if (!Number.isFinite(age) || age > 5 * 60 * 1000) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex'), 'hex');
  const given = Buffer.from(signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function reply(req, res, status, message) {
  if (req.headers.accept?.includes('application/json')) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders });
    res.end(JSON.stringify({ ok: status < 300, message }));
    return;
  }
  // Réponse HTML pour les navigateurs sans JavaScript
  const safe = message.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders });
  res.end(`<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>IA-LOCAL : votre demande</title><link rel="stylesheet" href="/assets/css/style.css"><main class="container narrow"><section><h1>Votre demande</h1><p>${safe}</p><p><a href="/">Retour à l’accueil</a></p></section></main></html>`);
}

const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};

// Aperçu local uniquement (SERVE_STATIC=1)
async function serveStatic(res, pathname, distDir) {
  let relative;
  try {
    relative = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index';
  } catch {
    relative = '404';
  }
  if (!extname(relative)) relative += '.html';
  let file = resolve(distDir, relative);
  let status = 200;
  let content;
  try {
    if (!file.startsWith(distDir + sep)) throw new Error('outside');
    content = await readFile(file);
  } catch {
    status = 404;
    file = join(distDir, '404.html');
    content = await readFile(file).catch(() => 'Page introuvable');
  }
  res.writeHead(status, {
    'Content-Type': mimeTypes[extname(file)] ?? 'application/octet-stream',
    ...securityHeaders,
  });
  res.end(content);
}

export async function createApp(env = process.env) {
  const dataDir = resolve(root, env.DATA_DIR || 'data');
  const distDir = resolve(root, 'dist');
  const sendMail = await createMailer(env);
  const allow = createLimiter({ max: Number(env.RATE_LIMIT || 5), windowMs: 15 * 60 * 1000 });
  const fallback = `Vous pouvez aussi nous joindre au ${config.phone}.`;
  const drain = () => flushOutbox(dataDir, sendMail).catch((error) => console.error('File de sortie :', error.code || error.name || error.message));
  let timer = null;
  if (sendMail) {
    await drain(); // vide la file existante dès le démarrage
    timer = setInterval(drain, Number(env.OUTBOX_INTERVAL_MS || 30_000));
    timer.unref?.(); // ne pas garder le processus ouvert (tests, exécution unitaire)
  }

  // IP réelle du client derrière un proxy (TRUST_PROXY=1) :
  // d'abord CF-Connecting-IP (Cloudflare), puis la première adresse de X-Forwarded-For,
  // puis X-Real-IP ; sinon l'adresse du socket.
  const firstHeaderIp = (value) => {
    const list = Array.isArray(value) ? value.join(', ') : value;
    return typeof list === 'string' ? (list.split(',')[0].trim() || undefined) : undefined;
  };
  const clientIp = (req) => {
    if (env.TRUST_PROXY === '1') {
      const trusted =
        firstHeaderIp(req.headers['cf-connecting-ip']) ??
        firstHeaderIp(req.headers['x-forwarded-for']) ??
        firstHeaderIp(req.headers['x-real-ip']);
      if (trusted) return trusted;
    }
    return req.socket.remoteAddress;
  };

  async function handleForm(req, res, form) {
    const ip = clientIp(req);
    const origin = req.headers.origin;
    if (origin && URL.parse(origin)?.host !== req.headers.host) {
      return reply(req, res, 403, 'Origine de la demande non autorisée.');
    }
    if (!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
      return reply(req, res, 415, 'Format de demande non pris en charge.');
    }
    if (!allow(ip)) {
      return reply(req, res, 429, `Trop d’envois. Réessayez dans quelques minutes. ${fallback}`);
    }
    let params;
    try {
      params = new URLSearchParams(await readBody(req));
    } catch {
      return reply(req, res, 413, 'Votre demande est trop longue.');
    }
    const success = 'Merci, votre demande a bien été envoyée. Nous vous répondrons rapidement.';
    if (params.get('site_web')) return reply(req, res, 200, success);

    const { data, errors } = validate(form, params);
    if (errors.length) return reply(req, res, 422, errors.join(' '));

    const receivedAt = new Date().toISOString();
    try {
      await mkdir(dataDir, { recursive: true, mode: 0o700 });
      await appendFile(join(dataDir, 'demandes.jsonl'), `${JSON.stringify({ receivedAt, form, ...data })}\n`, { mode: 0o600 });
    } catch (error) {
      console.error('Enregistrement impossible :', error.code);
      return reply(req, res, 500, `Votre demande n’a pas pu être enregistrée. ${fallback}`);
    }

    const { subject, fields } = forms[form];
    const mail = {
      from: env.MAIL_FROM || env.SMTP_USER,
      to: env.MAIL_TO || config.email,
      replyTo: { name: data.nom, address: data.email },
      subject: `[IA-LOCAL] ${subject} – ${data.nom}`,
      text: [`Reçu le ${receivedAt}`, ...Object.entries(fields).map(([name, f]) => `${f.label} : ${data[name] || '—'}`)].join('\n'),
    };

    if (sendMail) {
      try {
        await sendMail(mail);
      } catch (error) {
        console.error('Envoi SMTP impossible :', error.code || error.name, '— e-mail mis en attente.');
        await enqueueMail(dataDir, form, mail, `SMTP injoignable : ${error.code || error.name || 'erreur inconnue'}`).catch(() => console.error('Mise en attente impossible.'));
      }
    } else {
      console.log('SMTP non configuré : e-mail mis en attente.');
      await enqueueMail(dataDir, form, mail, 'SMTP non configuré').catch(() => console.error('Mise en attente impossible.'));
    }
    return reply(req, res, 200, success);
  }

  // Stripe Checkout : aucune donnée de carte ne passe par le site — le paiement se fait
  // sur la page Stripe. Ici on ne crée que la session (identifiants de prix + quantités).
  async function handleCheckout(req, res) {
    if (!env.STRIPE_SECRET_KEY) return reply(req, res, 503, 'Paiement en ligne non configuré.');
    if (!req.headers['content-type']?.startsWith('application/json')) {
      return reply(req, res, 415, 'Format de demande non pris en charge.');
    }
    if (!allow(clientIp(req))) return reply(req, res, 429, 'Trop de demandes. Réessayez dans quelques minutes.');
    let payload;
    try {
      payload = JSON.parse(await readBody(req));
    } catch {
      return reply(req, res, 400, 'Corps de la demande invalide.');
    }
    const lineItems = [];
    for (const item of Array.isArray(payload?.lineItems) ? payload.lineItems : []) {
      const price = typeof item?.price === 'string' ? item.price.trim() : '';
      const quantity = Number(item?.quantity ?? 1);
      if (!/^price_[A-Za-z0-9]{8,}$/.test(price) || !Number.isInteger(quantity) || quantity < 1 || quantity > 100) {
        return reply(req, res, 422, 'Produit invalide.');
      }
      lineItems.push({ price, quantity });
    }
    if (!lineItems.length) return reply(req, res, 422, 'Aucun produit à payer.');
    const siteUrl = (env.SITE_URL || config.siteUrl).replace(/\/+$/, '');
    const absoluteUrl = (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : undefined;
      } catch {
        return undefined;
      }
    };
    const body = new URLSearchParams({
      mode: 'payment',
      success_url: absoluteUrl(payload?.successUrl) ?? `${siteUrl}/contact-ia-local`,
      cancel_url: absoluteUrl(payload?.cancelUrl) ?? siteUrl,
    });
    lineItems.forEach((item, index) => {
      body.append(`line_items[${index}][price]`, item.price);
      body.append(`line_items[${index}][quantity]`, String(item.quantity));
    });
    let response;
    try {
      response = await fetch('https://api.stripe.com/v1/checkout/sessions', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(env.STRIPE_SECRET_KEY).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body,
      });
    } catch (error) {
      console.error('Stripe injoignable :', error.code || error.name);
      return reply(req, res, 502, 'Paiement momentanément indisponible. Réessayez plus tard.');
    }
    const session = await response.json().catch(() => ({}));
    if (!response.ok || !session.url) {
      console.error('Stripe a refusé la session :', session?.error?.code || response.status);
      return reply(req, res, 502, 'Paiement momentanément indisponible. Réessayez plus tard.');
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders });
    res.end(JSON.stringify({ url: session.url }));
  }

  // Webhook Stripe : la signature est vérifiée avant tout traitement.
  // « checkout.session.completed » → la commande est journalisée dans orders.jsonl
  // (montant, devise, e-mail, descriptions — jamais de données de carte).
  async function handleStripeWebhook(req, res) {
    if (!env.STRIPE_WEBHOOK_SECRET) return reply(req, res, 503, 'Webhook non configuré.');
    let raw;
    try {
      raw = await readBody(req);
    } catch {
      return reply(req, res, 413, 'Demande trop longue.');
    }
    if (!verifyStripeSignature(raw, req.headers['stripe-signature'], env.STRIPE_WEBHOOK_SECRET)) {
      return reply(req, res, 400, 'Signature de la demande invalide.');
    }
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      return reply(req, res, 400, 'Événement invalide.');
    }
    if (event?.type === 'checkout.session.completed') {
      const session = event.data?.object ?? {};
      await withOutbox(dataDir, async (dir) => {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await appendFile(
          join(dir, 'orders.jsonl'),
          `${JSON.stringify({
            receivedAt: new Date().toISOString(),
            session: {
              id: session.id ?? null,
              amountTotal: session.amount_total ?? null,
              currency: session.currency ?? null,
              email: session.customer_details?.email ?? null,
              lineItems: (Array.isArray(session.line_items) ? session.line_items : []).map((item) => ({
                description: item?.description ?? null,
                quantity: item?.quantity ?? null,
              })),
            },
          })}\n`,
          { mode: 0o600 },
        );
      }).catch((error) => console.error('Journalisation de la commande :', error.code || error.name));
    }
    return reply(req, res, 200, 'ok');
  }

  const server = createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname === '/health' && (req.method === 'GET' || req.method === 'HEAD')) {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...securityHeaders });
        return res.end('ok');
      }
      const form = pathname.match(/^\/api\/(contact|devis)$/)?.[1];
      if (form && req.method === 'POST') return await handleForm(req, res, form);
      if (pathname === '/api/checkout' && req.method === 'POST') return await handleCheckout(req, res);
      if (pathname === '/api/stripe/webhook' && req.method === 'POST') return await handleStripeWebhook(req, res);
      if (env.SERVE_STATIC === '1' && ['GET', 'HEAD'].includes(req.method)) {
        return await serveStatic(res, pathname, distDir);
      }
      res.writeHead(404, securityHeaders).end();
    } catch (error) {
      console.error('Erreur serveur :', error.name);
      if (!res.headersSent) res.writeHead(500, securityHeaders);
      res.end();
    }
  });
  // Arrêt gracieux : coupe le timer de réessai puis vide la file d'e-mails en attente.
  server.shutdown = async () => {
    if (timer) clearInterval(timer);
    await drain();
  };
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === 'status') {
    const dataDir = resolve(root, process.env.DATA_DIR || 'data');
    const entries = await readOutbox(dataDir);
    const pending = entries.filter((entry) => entry.status === 'pending');
    const sent = entries.filter((entry) => entry.status === 'sent');
    console.log(`File de sortie e-mails — ${join(dataDir, 'outbox.jsonl')}`);
    console.log(`En attente : ${pending.length} · Envoyés : ${sent.length}`);
    if (!entries.length) {
      console.log('File vide.');
    } else {
      for (const entry of [...pending, ...sent]) {
        console.log(`\n[${entry.status === 'pending' ? 'EN ATTENTE' : 'envoyé'}] ${entry.mail.subject}`);
        console.log(`    reçu le ${entry.enqueuedAt} · ${entry.attempts} essai${entry.attempts > 1 ? 's' : ''} de réenvoi`);
        if (entry.status === 'sent') {
          console.log(`    envoyé le ${entry.sentAt}`);
        } else {
          console.log(`    dernier problème : ${entry.lastError ?? 'en attente du premier essai'}${entry.lastAttempt ? ` (${entry.lastAttempt})` : ''}`);
        }
      }
    }
    process.exit(pending.length ? 1 : 0); // code de sortie non nul s’il reste des e-mails en attente (surveillance cron)
  }
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '127.0.0.1';
  const server = await createApp();
  await new Promise((done) => server.listen(port, host, done));
  console.log(`IA-LOCAL : http://${host}:${port}`);

  // Arrêt gracieux (SIGTERM de Docker/Kubernetes) : plus d'écoutes, les requêtes en cours
  // se terminent, puis la file d'e-mails est vidée avant de sortir.
  let closing = false;
  const stop = (signal) => {
    if (closing) return;
    closing = true;
    console.log(`${signal} reçu : arrêt en cours…`);
    setTimeout(() => process.exit(1), 10_000).unref(); // sécurité si des connexions restent ouvertes
    server.close(() => {
      server
        .shutdown()
        .then(() => process.exit(0))
        .catch((error) => {
          console.error('Arrêt :', error.code || error.name);
          process.exit(1);
        });
    });
    server.closeIdleConnections?.(); // ne pas attendre les connexions keep-alive inactives
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
