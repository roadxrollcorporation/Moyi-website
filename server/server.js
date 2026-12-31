// Service de formulaire minimal. En production, Nginx sert dist/ et relaie /api/ ici.
import { createServer } from 'node:http';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(root, 'site.config.json'), 'utf8'));
const MAX_BODY = 20_000;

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
      usage: { label: 'Usage', required: true, max: 100, list: true },
      confidentialite: { label: 'Contrainte de confidentialité', required: true, max: 100 },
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

function reply(req, res, status, message) {
  if (req.headers.accept?.includes('application/json')) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: status < 300, message }));
    return;
  }
  // Réponse HTML pour les navigateurs sans JavaScript
  const safe = message.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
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
  res.writeHead(status, { 'Content-Type': mimeTypes[extname(file)] ?? 'application/octet-stream' });
  res.end(content);
}

export async function createApp(env = process.env) {
  const dataDir = resolve(root, env.DATA_DIR || 'data');
  const distDir = resolve(root, 'dist');
  const production = env.NODE_ENV === 'production';
  const sendMail = await createMailer(env);
  const allow = createLimiter({ max: Number(env.RATE_LIMIT || 5), windowMs: 15 * 60 * 1000 });
  const fallback = `Vous pouvez nous écrire à ${config.email} ou appeler le ${config.phone}.`;

  async function handleForm(req, res, form) {
    const ip = (env.TRUST_PROXY === '1' && req.headers['x-real-ip']) || req.socket.remoteAddress;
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

    const notSent = `Votre demande est enregistrée mais l’e-mail n’a pas pu partir. ${fallback}`;
    if (!sendMail) {
      if (production) {
        console.error('SMTP_HOST manquant : e-mail non envoyé.');
        return reply(req, res, 502, notSent);
      }
      return reply(req, res, 200, 'Mode test local : votre demande est enregistrée dans data/demandes.jsonl. Aucun e-mail n’est envoyé (SMTP non configuré).');
    }

    const { subject, fields } = forms[form];
    try {
      await sendMail({
        from: env.MAIL_FROM || env.SMTP_USER,
        to: env.MAIL_TO || config.email,
        replyTo: { name: data.nom, address: data.email },
        subject: `[IA-LOCAL] ${subject} – ${data.nom}`,
        text: [`Reçu le ${receivedAt}`, ...Object.entries(fields).map(([name, f]) => `${f.label} : ${data[name] || '—'}`)].join('\n'),
      });
    } catch (error) {
      console.error('Envoi SMTP impossible :', error.code || error.name);
      return reply(req, res, 502, notSent);
    }
    return reply(req, res, 200, success);
  }

  return createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      const form = pathname.match(/^\/api\/(contact|devis)$/)?.[1];
      if (form && req.method === 'POST') return await handleForm(req, res, form);
      if (env.SERVE_STATIC === '1' && ['GET', 'HEAD'].includes(req.method)) {
        return await serveStatic(res, pathname, distDir);
      }
      res.writeHead(404).end();
    } catch (error) {
      console.error('Erreur serveur :', error.name);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || '127.0.0.1';
  (await createApp()).listen(port, host, () => console.log(`IA-LOCAL : http://localhost:${port}`));
}
