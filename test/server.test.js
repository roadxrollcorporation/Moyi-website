import { test, after } from 'node:test';
import assert from 'node:assert/strict';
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
  return { url, post, saved, outbox };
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
