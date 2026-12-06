#!/usr/bin/env node
/*
 * Veille des textes par l'API Légifrance (PISTE) — conventions absentes de la base ouverte KALI.
 *
 * Pour chaque article relié au calcul (tools/veille-piste-cibles.json), le script lit l'article
 * sur l'API Légifrance et le compare à une photographie de référence (veille/piste-reference.json) :
 * texte modifié, changement d'état (en vigueur, modifié, abrogé…), nouvelle version, article introuvable.
 * Il ne modifie jamais le calcul : il produit un rapport à relire.
 *
 * Identifiants : jamais dans le code ni dans le dépôt.
 *   - en local : fichier .env (non publié) à la racine du dépôt ou dans tools/ :
 *       PISTE_CLIENT_ID=...
 *       PISTE_CLIENT_SECRET=...
 *   - sur GitHub : secrets du dépôt PISTE_CLIENT_ID et PISTE_CLIENT_SECRET.
 *   PISTE_SANDBOX=1 pour utiliser l'environnement de test (données différentes de la production).
 *
 * Usage :
 *   node tools/veille-piste.js            contrôle et rapport (crée la référence au premier lancement)
 *   node tools/veille-piste.js --init     (re)crée la référence à partir de l'état actuel des textes
 *   node tools/veille-piste.js --test     vérifie seulement la connexion (jeton + 1 article)
 * Sorties : veille/piste-rapport.json, veille/piste-rapport.md, veille/piste-reference.json
 * Node 18 ou plus (fetch intégré). Aucune dépendance.
 */
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'veille');
const CIBLES = path.join(__dirname, 'veille-piste-cibles.json');
const REF = path.join(OUT, 'piste-reference.json');
const args = new Set(process.argv.slice(2));

/* --- .env minimal (pas de dépendance) --- */
for (const f of [path.join(ROOT, '.env'), path.join(__dirname, '.env')]) {
  if (!fs.existsSync(f)) continue;
  for (const l of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(l);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const SANDBOX = process.env.PISTE_SANDBOX === '1';
const TOKEN_URL = SANDBOX ? 'https://sandbox-oauth.piste.gouv.fr/api/oauth/token' : 'https://oauth.piste.gouv.fr/api/oauth/token';
const API = (SANDBOX ? 'https://sandbox-api.piste.gouv.fr' : 'https://api.piste.gouv.fr') + '/dila/legifrance/lf-engine-app';
const PAUSE_MS = +(process.env.PISTE_PAUSE_MS || 250);   // politesse envers l'API (quotas PISTE)

const sleep = ms => new Promise(r => setTimeout(r, ms));
const today = () => new Date().toISOString().slice(0, 10);
const fr = d => d ? d.split('-').reverse().join('/') : '';
const dateOf = v => { if (v == null || v === '') return ''; const n = typeof v === 'number' ? v : Date.parse(v); if (!isFinite(n)) return String(v); const d = new Date(n); return d.getUTCFullYear() >= 2999 ? '' : d.toISOString().slice(0, 10); };
const texteBrut = a => String(a.texte || a.texteHtml || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const empreinte = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex').slice(0, 16);

/* --- Mode test hors ligne (développement) : PISTE_MOCK=fichier.json { "KALIARTI…": {article} } --- */
const MOCK = process.env.PISTE_MOCK ? JSON.parse(fs.readFileSync(process.env.PISTE_MOCK, 'utf8')) : null;

let token = null;
async function getToken() {
  if (MOCK) return 'mock';
  const id = process.env.PISTE_CLIENT_ID, secret = process.env.PISTE_CLIENT_SECRET;
  if (!id || !secret) throw new Error('Identifiants absents : définir PISTE_CLIENT_ID et PISTE_CLIENT_SECRET (fichier .env ou secrets GitHub).');
  const body = new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret, scope: 'openid' });
  const r = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });
  if (!r.ok) throw new Error(`Jeton PISTE refusé (HTTP ${r.status}). Vérifier les identifiants et que l'application est bien reliée à l'API Légifrance${SANDBOX ? ' (sandbox)' : ' (production)'}.`);
  const j = await r.json(); if (!j.access_token) throw new Error('Réponse PISTE sans jeton.');
  token = j.access_token; return token;
}
async function api(route, payload, essai = 0) {
  if (MOCK) { if (route === '/consult/getArticle') { const a = MOCK[payload.id]; return a ? { article: a } : { article: null }; } return {}; }
  if (!token) await getToken();
  const r = await fetch(API + route, { method: 'POST', headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Accept': 'application/json' }, body: JSON.stringify(payload) });
  if (r.status === 401 && essai < 1) { token = null; return api(route, payload, essai + 1); }
  if ((r.status === 429 || r.status >= 500) && essai < 3) { await sleep(2000 * (essai + 1)); return api(route, payload, essai + 1); }
  if (!r.ok) { const e = new Error(`HTTP ${r.status} sur ${route}`); e.status = r.status; throw e; }
  return r.json();
}

/* Photographie d'un article : état, dates, numéro, empreinte du texte, version en vigueur la plus récente. */
async function photo(aid) {
  const j = await api('/consult/getArticle', { id: aid });
  const a = j && j.article;
  if (!a || !a.id) return null;
  const versions = Array.isArray(a.articleVersions) ? a.articleVersions : [];
  const enVig = versions.filter(v => /VIGUEUR/.test(v.etat || '') && v.id !== a.id)
    .sort((x, y) => (+y.dateDebut || 0) - (+x.dateDebut || 0))[0];
  return { num: a.num || '', etat: a.etat || '', debut: dateOf(a.dateDebut), fin: dateOf(a.dateFin), hash: empreinte(texteBrut(a)),
    longueur: texteBrut(a).length, versionVigueur: enVig ? enVig.id : '' };
}

async function main() {
  const C = JSON.parse(fs.readFileSync(CIBLES, 'utf8')).conventions;
  fs.mkdirSync(OUT, { recursive: true });

  if (args.has('--test')) {
    await getToken();
    const id0 = Object.keys(C)[0], aid0 = C[id0][0].aid;
    const p = await photo(aid0);
    console.log(p ? `Connexion PISTE réussie${SANDBOX ? ' (sandbox)' : ''}. IDCC ${id0}, ${C[id0][0].label} : ${p.etat || 'état inconnu'}${p.debut ? ', en vigueur depuis le ' + fr(p.debut) : ''}.`
                  : `Connexion réussie, mais l'article ${aid0} est introuvable${SANDBOX ? ' dans la sandbox (données différentes de la production)' : ''}.`);
    return;
  }

  const init = args.has('--init') || !fs.existsSync(REF);
  const ref = init ? null : JSON.parse(fs.readFileSync(REF, 'utf8'));
  const nouv = { date: today(), source: 'API Légifrance (PISTE)' + (SANDBOX ? ' — sandbox' : ''), articles: {} };
  const alertes = [], erreurs = [];
  let n = 0;
  const total = Object.values(C).reduce((s, l) => s + l.length, 0);

  for (const [id, arts] of Object.entries(C)) {
    for (const { label, aid } of arts) {
      n++;
      let p = null;
      try { p = await photo(aid); }
      catch (e) { erreurs.push({ id, aid, label, erreur: e.message }); if (ref && ref.articles[aid]) nouv.articles[aid] = ref.articles[aid]; await sleep(PAUSE_MS); continue; }
      if (process.stdout.isTTY) process.stdout.write(`\r${n}/${total} articles contrôlés`); else if (n % 40 === 0) console.log(`${n}/${total} articles contrôlés`);
      const avant = ref && ref.articles[aid];
      if (!p) {
        if (avant) alertes.push({ id, aid, label, cite: true, type: 'article disparu', detail: "L'article n'est plus renvoyé par l'API (nouvelle version ou article retiré)." });
        else erreurs.push({ id, aid, label, erreur: 'Article introuvable (identifiant à vérifier).' });
        await sleep(PAUSE_MS); continue;
      }
      nouv.articles[aid] = { id, label, ...p };
      if (avant) {
        if (avant.etat !== p.etat) alertes.push({ id, aid, label, cite: true, type: `changement d'état : ${avant.etat || '?'} → ${p.etat || '?'}`, detail: p.fin ? `Fin de vigueur le ${fr(p.fin)}.` : '', nouvelle: p.versionVigueur || '' });
        else if (avant.hash !== p.hash) alertes.push({ id, aid, label, cite: true, type: 'texte modifié', detail: `Longueur du texte : ${avant.longueur} → ${p.longueur} caractères.` });
        else if (p.versionVigueur && p.versionVigueur !== avant.versionVigueur) alertes.push({ id, aid, label, cite: true, type: 'nouvelle version', detail: 'Une version plus récente de l\'article est en vigueur.', nouvelle: p.versionVigueur });
      }
      await sleep(PAUSE_MS);
    }
  }
  if (process.stdout.isTTY) process.stdout.write('\n');

  if (init) {
    fs.writeFileSync(REF, JSON.stringify(nouv, null, 1));
    console.log(`Référence créée : ${Object.keys(nouv.articles).length} articles (${Object.keys(C).length} conventions), ${erreurs.length} erreur(s).`);
  }
  const rapport = { date: today(), reference: init ? today() : ref.date, source: nouv.source, conventions: Object.keys(C).length,
    articles: total, controles: Object.keys(nouv.articles).length, alertes, erreurs, init };
  fs.writeFileSync(path.join(OUT, 'piste-rapport.json'), JSON.stringify(rapport, null, 1));

  const md = [`# Veille des textes — API Légifrance`, ``, `Contrôle du ${fr(rapport.date)}, référence du ${fr(rapport.reference)} : ${rapport.conventions} conventions, ${rapport.controles}/${total} articles lus.`, ``];
  if (init) md.push(`Premier lancement : la référence vient d'être établie, il n'y a donc pas encore de comparaison.`, ``);
  if (alertes.length) { md.push(`## ${alertes.length} article(s) à relire`, ``); for (const a of alertes) md.push(`- **IDCC ${a.id}**, ${a.label} : ${a.type}. ${a.detail || ''} [Légifrance](https://www.legifrance.gouv.fr/conv_coll/article/${a.aid})${a.nouvelle ? ` — [nouvelle version](https://www.legifrance.gouv.fr/conv_coll/article/${a.nouvelle})` : ''}`); md.push(''); }
  else if (!init) md.push(`Aucun changement sur les articles suivis.`, ``);
  if (erreurs.length) { md.push(`## ${erreurs.length} erreur(s) de lecture`, ``); for (const e of erreurs) md.push(`- IDCC ${e.id}, ${e.label} (${e.aid}) : ${e.erreur}`); md.push(''); }
  md.push(`_Le calcul de l'outil n'est jamais modifié automatiquement : chaque alerte se relit sur Légifrance avant toute mise à jour._`);
  fs.writeFileSync(path.join(OUT, 'piste-rapport.md'), md.join('\n') + '\n');

  console.log(`${alertes.length} alerte(s), ${erreurs.length} erreur(s). Rapport : veille/piste-rapport.md`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `alertes=${alertes.length}\nerreurs=${erreurs.length}\ninit=${init ? 1 : 0}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.join('\n') + '\n');
}

main().catch(e => { console.error('\n' + e.message); process.exit(1); });
