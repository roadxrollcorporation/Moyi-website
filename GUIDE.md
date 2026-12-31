# Guide : modifier le site

Après chaque modification : `npm run build`, puis `npm test`. En local, relancez `npm run preview`.

## Modifier un texte

| Contenu | Fichier |
|---|---|
| Nom, domaine, e-mail, téléphone, informations légales | `site.config.json` |
| Texte d’une page | `src/pages/<nom-de-la-page>.html` |
| Questions fréquentes | `src/data/faq.json` (`accueil` et `complet`) |
| Configurations matérielles | `src/data/materiel.json` |
| Menu et pied de page | `build.js` (`menu` et `layout`) |
| Couleurs et mise en forme | `src/assets/css/style.css` (variables en tête) |

Chaque page commence par un commentaire contenant son `title` et sa `description` (uniques, avec « IA-LOCAL » ou « IA locale »). Gardez un seul `<h1>` par page. Le nom du fichier est l’adresse de la page.

Écrivez `{{brand}}` et `{{phone}}` plutôt que les valeurs elles-mêmes. L’e-mail (`email` dans `site.config.json`) sert de destinataire des formulaires mais ne doit pas être affiché sur le site.

## Ajouter une configuration matérielle

Ajouter un bloc dans `src/data/materiel.json` :

```json
{
  "id": "serveur-double-gpu",
  "profil": "Plusieurs services",
  "machine": "Serveur à deux cartes graphiques",
  "usage": "Forte charge et traitements parallèles.",
  "utilisateurs": "à mesurer",
  "points": ["Puissance répartie", "Évolutif"]
}
```

La carte apparaît sur l’accueil et la page Matériel, et la configuration est proposée dans le formulaire de devis. `id` doit être unique, sans espace ni accent (50 caractères maximum).

## Changer les images

Modifier `scripts/generate-images.js`, puis `npm install --no-save sharp && npm run images`.

## Ajouter un fait « risque du cloud »

Toujours avec une source officielle et une date, sur `src/pages/pourquoi-ia-local.html`.

## E-mails des formulaires : vérification et file d’attente

Chaque demande est d’abord enregistrée dans `data/demandes.jsonl`, puis l’e-mail est envoyé via SMTP.
Si l’envoi échoue (SMTP injoignable ou non configuré), l’e-mail est mis en attente dans `data/outbox.jsonl`
et réessayé automatiquement au démarrage du service puis toutes les 30 s (`OUTBOX_INTERVAL_MS`) jusqu’à succès.
Le visiteur reçoit le message « Merci » dans tous les cas : rien n’est perdu.

Vérifier l’état de la file (sortie 1 s’il reste des e-mails en attente, pratique pour une surveillance cron) :

```bash
npm run outbox
```

Le service journalise chaque tentative : `E-mail envoyé : …` ou `Envoi toujours en attente : … — <code d’erreur>`
(`journalctl -u moyi-ia-local` en production). Côté réception, contrôler la boîte `roadxrollcorporation@gmail.com`
(entrée ou spam) avec l’objet `[IA-LOCAL] …` et le champ « De » du répondant.
