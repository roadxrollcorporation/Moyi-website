// Régénère les images (nécessite : npm install --no-save sharp). Les fichiers produits sont déjà fournis.
import { writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'src/assets/img');
const { brand } = JSON.parse(readFileSync(join(root, 'site.config.json'), 'utf8'));
const font = "font-family='Ubuntu, DejaVu Sans, sans-serif'";

const logo = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'><rect width='64' height='64' rx='14' fill='#14447a'/><path d='M12 31 32 13l20 18v21H12z' fill='none' stroke='#fff' stroke-width='4' stroke-linejoin='round'/><rect x='23' y='33' width='18' height='6' rx='2' fill='#fff'/><rect x='23' y='42' width='18' height='6' rx='2' fill='#fff'/></svg>`;

const schema = `<svg xmlns='http://www.w3.org/2000/svg' width='960' height='720' viewBox='0 0 960 720' ${font}>
  <rect width='960' height='720' fill='#fbfbf9'/>
  <path d='M60 250 480 40l420 210v420H60z' fill='#f0f3f7' stroke='#14447a' stroke-width='8' stroke-linejoin='round'/>
  <text x='480' y='190' text-anchor='middle' font-size='44' font-weight='700' fill='#14447a'>Vos locaux</text>
  <g fill='#fff' stroke='#14447a' stroke-width='6'>
    <rect x='110' y='290' width='270' height='230' rx='20'/>
    <rect x='580' y='290' width='270' height='230' rx='20'/>
  </g>
  <g fill='none' stroke='#14447a' stroke-width='7' stroke-linecap='round'>
    <circle cx='200' cy='355' r='26'/><path d='M155 435c0-60 90-60 90 0'/>
    <circle cx='300' cy='355' r='26'/><path d='M255 435c0-60 90-60 90 0'/>
    <rect x='640' y='330' width='150' height='48' rx='10'/><rect x='640' y='392' width='150' height='48' rx='10'/>
    <path d='M665 354h.1M665 416h.1' stroke-width='14'/>
    <path d='M400 405h160M420 385l-20 20 20 20M540 385l20 20-20 20'/>
  </g>
  <g font-size='30' font-weight='700' fill='#24292f' text-anchor='middle'>
    <text x='245' y='490'>Vos équipes</text>
    <text x='715' y='490'>Votre serveur IA</text>
    <text x='480' y='370' font-size='27'>Réseau</text>
    <text x='480' y='455' font-size='27'>interne</text>
  </g>
  <rect x='250' y='570' width='460' height='68' rx='34' fill='#14447a'/>
  <text x='480' y='615' text-anchor='middle' font-size='32' font-weight='700' fill='#fff'>Rien ne part dans le cloud</text>
</svg>`;

const og = `<svg xmlns='http://www.w3.org/2000/svg' width='1200' height='630' ${font}>
  <rect width='1200' height='630' fill='#14447a'/>
  <text x='80' y='170' font-size='110' font-weight='700' fill='#fff'>IA-LOCAL</text>
  <text x='80' y='290' font-size='54' fill='#fff'>L’IA d’entreprise qui tourne chez vous,</text>
  <text x='80' y='365' font-size='54' fill='#fff'>pas dans le cloud.</text>
  <text x='80' y='540' font-size='38' fill='#cfe0f5'>${brand} · Serveurs d’IA locale installés dans vos locaux</text>
</svg>`;

writeFileSync(join(out, 'favicon.svg'), logo);
await sharp(Buffer.from(logo), { density: 576 }).resize(512, 512).png().toFile(join(out, 'logo.png'));
await sharp(Buffer.from(schema)).webp({ quality: 85 }).toFile(join(out, 'schema-ia-locale.webp'));
await sharp(Buffer.from(og)).png().toFile(join(out, 'og-image.png'));
console.log('Images générées dans src/assets/img');
