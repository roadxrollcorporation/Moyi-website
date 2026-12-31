# Site IA-LOCAL – Moyi

Site vitrine statique (HTML/CSS/JS) et petit service Node pour les formulaires. Aucun CMS, traceur ni service tiers.

Pour modifier les textes ou les configurations matérielles : voir [GUIDE.md](GUIDE.md).

## Essai en local

Prérequis : Node.js 22 ou plus.

```bash
npm install
npm run preview
```

Ouvrir <http://moyi-ia-local.localhost:8080> (ou <http://localhost:8080>). Les demandes sont enregistrées dans `data/demandes.jsonl` ; sans SMTP configuré, les e-mails sont mis en attente dans `data/outbox.jsonl` et partent automatiquement dès que le SMTP est joignable. Vérification : `npm run outbox`.

```bash
npm test
```

## À compléter avant la mise en ligne (bloquant)

- [ ] Acheter le domaine `moyi-ia-local.fr` (disponibilité non vérifiée auprès d’un bureau d’enregistrement). `ia-local.fr` est déjà enregistré.
- [x] Créer la boîte `contact@moyi-ia-local.fr` (ou changer `email` dans `site.config.json`).
- [x] Remplacer le numéro fictif `01 99 00 00 00`.
- [ ] Remplir `legal` dans `site.config.json` (mentions légales, confidentialité, CGV).
- [ ] Faire valider les CGV et la politique de confidentialité par un juriste.
- [ ] Vérifier que la mention « Site hébergé en France » correspond à votre hébergeur.
- [ ] Relire les affirmations commerciales et les sources de la page « Pourquoi IA-LOCAL ».

`npm run build` liste les champs encore vides.

## Mise en ligne (Debian/Ubuntu)

1. Faire pointer les enregistrements DNS A/AAAA de `moyi-ia-local.fr` et `www` vers le serveur.
2. Installer Nginx, Certbot et Node.js 22+ (le service attend `/usr/bin/node`).
   ```bash
   sudo apt install nginx certbot python3-certbot-nginx
   ```
3. Copier le projet, construire et créer l’utilisateur du service :
   ```bash
   sudo useradd --system --no-create-home --shell /usr/sbin/nologin moyi
   sudo mkdir -p /var/www/moyi-ia-local
   sudo cp -r . /var/www/moyi-ia-local
   cd /var/www/moyi-ia-local
   sudo npm ci --omit=dev && sudo npm run build
   ```
4. Configurer les secrets :
   ```bash
   sudo install -m 600 .env.example /etc/moyi-ia-local.env
   sudoedit /etc/moyi-ia-local.env
   ```
5. Activer le service et Nginx :
   ```bash
   sudo cp deploy/moyi-ia-local.service /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now moyi-ia-local
   sudo cp deploy/nginx.conf /etc/nginx/conf.d/moyi-ia-local.conf
   sudo nginx -t && sudo systemctl reload nginx
   ```
6. Activer HTTPS avec Let’s Encrypt (renouvellement automatique) :
   ```bash
   sudo certbot --nginx -d moyi-ia-local.fr -d www.moyi-ia-local.fr --redirect
   sudo certbot renew --dry-run
   ```
7. **Tester le SMTP** : envoyer le formulaire de contact et vérifier la réception (objet `[IA-LOCAL] Contact – <nom>`). En cas d’échec, l’e-mail passe en attente dans `outbox.jsonl` et part automatiquement dès que le SMTP redevient joignable : `npm run outbox` pour l’état de la file, `journalctl -u moyi-ia-local` pour le code d’erreur (le contenu des messages n’est pas journalisé).
8. Déclarer `https://moyi-ia-local.fr/sitemap.xml` dans Google Search Console.

Pour un autre domaine : modifier `siteUrl` dans `site.config.json` et `server_name` dans la configuration Nginx, puis reconstruire.

## Copies des demandes

Elles sont dans `/var/lib/moyi-ia-local/demandes.jsonl` (une ligne par demande, lisible par le seul service et root). La file d’attente des e-mails est dans `/var/lib/moyi-ia-local/outbox.jsonl` (mêmes précautions : elle contient l’expéditeur et le contenu). La politique de confidentialité prévoit leur suppression au plus tard 3 ans après le dernier contact : à faire périodiquement. Ces fichiers doivent être sauvegardés et protégés.

## Sécurité des formulaires

Validation navigateur et serveur, champ piège, limite de 5 envois par 15 minutes et par adresse IP (plus la limite Nginx), taille limitée, contrôle de l’origine, aucune pièce jointe.
