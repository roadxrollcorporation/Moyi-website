import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createServer as createTcpServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/server.js';

const cleanups = [];
after(async () => {
  for (const cleanup of cleanups) await cleanup();
});

const listen = (server) =>
  new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));

async function start(env = {}, dataDir = null) {
  const dir = dataDir ?? (await mkdtemp(join(tmpdir(), 'moyi-')));
  const server = await createApp({ DATA_DIR: dir, SERVE_STATIC: '1', ...env });
  const port = await listen(server);
  cleanups.push(() => new Promise((done) => server.close(done)));
  if (!dataDir) cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const url = `http://127.0.0.1:${port}`;
  const post = async (path, fields, headers = {}) => {
    const response = await fetch(url + path, {
      method: 'POST',
      headers: { Accept: 'application/json', ...headers },
      body: new URLSearchParams(fields),
    });
    return { status: response.status, ...(await response.json()) };
  };
  const saved = () => readFile(join(dir, 'demandes.jsonl'), 'utf8').catch(() => '');
  const outbox = () =>
    readFile(join(dir, 'outbox.jsonl'), 'utf8')
      .then((raw) => raw.split('\n').filter(Boolean).map((line) => JSON.parse(line)))
      .catch(() => []);
  return { url, dir, post, saved, outbox };
}

function fakeSmtp() {
  const messages = [];
  const server = createTcpServer((socket) => {
    let buffer = '';
    let inData = false;
    socket.write('220 test\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk;
      let end;
      while ((end = buffer.indexOf(inData ? '\r\n.\r\n' : '\r\n')) !== -1) {
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + (inData ? 5 : 2));
        if (inData) {
          messages.push(part);
          inData = false;
          socket.write('250 ok\r\n');
        } else if (/^DATA/i.test(part)) {
          inData = true;
          socket.write('354 go\r\n');
        } else if (/^QUIT/i.test(part)) {
          socket.end('221 bye\r\n');
        } else {
          socket.write('250 ok\r\n');
        }
      }
    });
  });
  return { server, messages };
}

const contact = { nom: 'Jeanne Test', email: 'jeanne@example.com', message: 'Bonjour', consentement: 'oui' };
const devis = {
  ...contact,
  societe: 'Cabinet Test',
  telephone: '01 99 00 12 34',
  secteur: 'Juridique',
  utilisateurs: '1 à 3',
  acces: '2 à 5 personnes',
  confidentialite: 'Secret professionnel',
};

test('envoie la demande par SMTP et en garde une copie', async () => {
  const smtp = fakeSmtp();
  const port = await listen(smtp.server);
  cleanups.push(() => new Promise((done) => smtp.server.close(done)));
  const app = await start({
    SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_ALLOW_PLAINTEXT: 'true',
    MAIL_FROM: 'site@example.com', MAIL_TO: 'pro@example.com',
  });

  const fields = new URLSearchParams(devis);
  fields.append('usage', 'Chat');
  fields.append('usage', 'Documents');
  const result = await app.post('/api/devis', fields);

  assert.equal(result.status, 200);
  assert.equal(smtp.messages.length, 1);
  assert.match(smtp.messages[0], /To: pro@example\.com/);
  assert.match(smtp.messages[0], /Reply-To: .*jeanne@example\.com/);
  assert.match(await app.saved(), /"usage":"Chat, Documents"/);
});

test('met l’e-mail en attente si le SMTP est injoignable, sans perdre la demande', async () => {
  const app = await start({ SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_ALLOW_PLAINTEXT: 'true' });
  const result = await app.post('/api/contact', contact);
  assert.equal(result.status, 200);
  assert.equal(result.ok, true);
  assert.match(await app.saved(), /Jeanne Test/);
  const entries = await app.outbox();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, 'pending');
  assert.match(entries[0].lastError, /SMTP injoignable/);
});

test('réenvoie les e-mails en attente dès que le SMTP redevient disponible', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'moyi-'));
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
  const broken = await start({
    SMTP_HOST: '127.0.0.1', SMTP_PORT: '1', SMTP_ALLOW_PLAINTEXT: 'true',
    MAIL_FROM: 'site@example.com', MAIL_TO: 'pro@example.com',
  }, dataDir);
  assert.equal((await broken.post('/api/contact', contact)).status, 200);
  assert.equal((await broken.outbox()).length, 1);

  const smtp = fakeSmtp();
  const port = await listen(smtp.server);
  cleanups.push(() => new Promise((done) => smtp.server.close(done)));
  const app = await start({
    SMTP_HOST: '127.0.0.1', SMTP_PORT: String(port), SMTP_ALLOW_PLAINTEXT: 'true',
    MAIL_FROM: 'site@example.com', MAIL_TO: 'pro@example.com',
  }, dataDir);

  const entries = await app.outbox();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].status, 'sent');
  assert.ok(entries[0].sentAt);
  assert.equal(smtp.messages.length, 1);
  assert.match(smtp.messages[0], /To: pro@example\.com/);
  assert.match(smtp.messages[0], /Reply-To: .*jeanne@example\.com/);
});

test('refuse les demandes incomplètes ou d’une autre origine', async () => {
  const app = await start();
  const missing = await app.post('/api/devis', { ...contact, email: 'invalide' });
  assert.equal(missing.status, 422);
  assert.match(missing.message, /E-mail : format non valide/);
  assert.match(missing.message, /Personnes ayant accès : champ obligatoire/);
  assert.match(missing.message, /Usage : champ obligatoire/);
  const foreign = await app.post('/api/contact', contact, { Origin: 'https://pirate.example' });
  assert.equal(foreign.status, 403);
  assert.equal(await app.saved(), '');
});

test('ignore les robots et limite le débit', async () => {
  const app = await start({ RATE_LIMIT: '2' });
  assert.equal((await app.post('/api/contact', { ...contact, site_web: 'spam' })).status, 200);
  assert.equal(await app.saved(), '');
  await app.post('/api/contact', contact);
  assert.equal((await app.post('/api/contact', contact)).status, 429);
  const entries = await app.outbox();
  assert.equal(entries.length, 1); // SMTP absent : l’e-mail est en attente, rien n’est perdu
  assert.equal(entries[0].status, 'pending');
  assert.match(entries[0].lastError, /SMTP non configuré/);
});

test('ne sert aucun fichier hors de dist/', async () => {
  const app = await start();
  const response = await fetch(`${app.url}/%2e%2e%2fsite.config.json`);
  assert.equal(response.status, 404);
});

test('chaque page a un seul H1 et un titre et une description SEO uniques', async () => {
  const dist = new URL('../dist/', import.meta.url);
  const seen = new Set();
  for (const file of (await readdir(dist)).filter((f) => f.endsWith('.html') && f !== '404.html')) {
    const html = await readFile(new URL(file, dist), 'utf8');
    assert.equal(html.match(/<h1[\s>]/g)?.length, 1, `${file} : H1`);
    for (const value of [html.match(/<title>(.*?)<\/title>/)[1], html.match(/name="description" content="(.*?)"/)[1]]) {
      assert.match(value, /IA-LOCAL|IA locale/, `${file} : ${value}`);
      assert.ok(!seen.has(value), `${file} : doublon ${value}`);
      seen.add(value);
    }
  }
});

test('répond « ok » à GET /health', async () => {
  const app = await start();
  const response = await fetch(`${app.url}/health`);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'ok');
});

test('lit l’IP réelle du client dans les en-têtes proxy (TRUST_PROXY=1)', async () => {
  const app = await start({ RATE_LIMIT: '2', TRUST_PROXY: '1' });
  const post = async (headers) => {
    const response = await fetch(app.url + '/api/contact', {
      method: 'POST',
      headers: { Accept: 'application/json', ...headers },
      body: new URLSearchParams(contact),
    });
    return response.status;
  };
  // CF-Connecting-IP identifie l’IP et est prioritaire sur X-Forwarded-For.
  assert.equal(await post({ 'CF-Connecting-IP': '203.0.113.1' }), 200);
  assert.equal(await post({ 'CF-Connecting-IP': '203.0.113.1' }), 200);
  assert.equal(await post({ 'CF-Connecting-IP': '203.0.113.2' }), 200); // autre IP : pas bloqué
  assert.equal(await post({ 'CF-Connecting-IP': '203.0.113.1' }), 429); // IP 1 : plafond atteint
  assert.equal(await post({ 'CF-Connecting-IP': '198.51.100.7', 'X-Forwarded-For': '200.1.1.1' }), 200);
  assert.equal(await post({ 'X-Forwarded-For': '200.1.1.1' }), 200); // 200.1.1.1 n’a jamais compté (CF gagnait)
  // X-Forwarded-For : seule la première adresse compte.
  assert.equal(await post({ 'X-Forwarded-For': '198.51.100.7, 10.0.0.1' }), 200);
  assert.equal(await post({ 'X-Forwarded-For': '198.51.100.7, 10.0.0.1' }), 429);
  // X-Real-IP en dernier recours.
  assert.equal(await post({ 'X-Real-IP': '192.0.2.9' }), 200);
  assert.equal(await post({ 'X-Real-IP': '192.0.2.9' }), 200);
  assert.equal(await post({ 'X-Real-IP': '192.0.2.9' }), 429);
});

test('ignore les en-têtes proxy sans TRUST_PROXY=1 (pas d’usurpation d’IP)', async () => {
  const app = await start({ RATE_LIMIT: '2' });
  const post = async (headers) => {
    const response = await fetch(app.url + '/api/contact', {
      method: 'POST',
      headers: { Accept: 'application/json', ...headers },
      body: new URLSearchParams(contact),
    });
    return response.status;
  };
  // Toutes les demandes comptent pour l’IP du socket, quelles que soient les en-têtes.
  assert.equal(await post({ 'CF-Connecting-IP': '203.0.113.1', 'X-Real-IP': '203.0.113.1' }), 200);
  assert.equal(await post({ 'CF-Connecting-IP': '203.0.113.2', 'X-Real-IP': '203.0.113.2' }), 200);
  assert.equal(await post({ 'CF-Connecting-IP': '203.0.113.3', 'X-Real-IP': '203.0.113.3' }), 429);
});

test('refuse /api/checkout si Stripe n’est pas configuré', async () => {
  const app = await start();
  const response = await fetch(`${app.url}/api/checkout`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ lineItems: [{ price: 'price_1234567890abcdef', quantity: 1 }] }),
  });
  assert.equal(response.status, 503);
});

test('journalise la commande sur un webhook Stripe valide, rejette une signature invalide', async () => {
  const secret = 'whsec_test_signature';
  const app = await start({ STRIPE_WEBHOOK_SECRET: secret });
  const payload = JSON.stringify({
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_1',
        amount_total: 9900,
        currency: 'eur',
        customer_details: { email: 'client@example.com' },
        line_items: [{ description: 'Audit IA', quantity: 1 }],
      },
    },
  });
  const sign = () => {
    const t = Math.floor(Date.now() / 1000);
    return `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex')}`;
  };
  const send = async (header) => {
    const response = await fetch(`${app.url}/api/stripe/webhook`, {
      method: 'POST',
      body: payload,
      headers: header ? { 'Stripe-Signature': header } : {},
    });
    return response.status;
  };
  assert.equal(await send(sign()), 200);
  const orders = await readFile(join(app.dir, 'orders.jsonl'), 'utf8');
  assert.match(orders, /"id":"cs_test_1"/);
  assert.match(orders, /client@example\.com/);
  assert.equal(await send('t=123,v1=deadbeef'), 400); // signature invalide
});
