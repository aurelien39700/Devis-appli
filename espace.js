/* ==========================================================================
   ESPACE CLIENT — logique de espace.html
   --------------------------------------------------------------------------
   Connexion (cookie de session posé par le serveur), lien d'invitation ou de
   nouveau mot de passe, l'encours du forfait de maintenance et les affaires
   en cours, Mon compte (mot de passe), ajustement du forfait. L'entrée dans
   l'espace joue la cinématique de l'atelier (la lame Somépré).
   Le serveur n'envoie jamais le détail du pointage : seulement un montant
   par affaire (voir serveur/espace.js).
   ========================================================================== */
(function () {
    'use strict';

    const API = window.location.origin + '/api/espace';
    const $ = s => document.querySelector(s);
    const $$ = s => Array.from(document.querySelectorAll(s));
    const esc = s => String(s == null ? '' : s)
        .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    // Rien de l'atelier ne doit traîner dans le stockage du navigateur (copies
    // laissées par les anciennes interfaces sur le même site) : on efface.
    try {
        Object.keys(localStorage).forEach(k => {
            if (/^(affaires_|devis_)/.test(k) || k === 'currentUser' || k === 'atelier_utilisateur') localStorage.removeItem(k);
        });
    } catch (e) { /* sans stockage */ }
    let donnees = null;   // ce que le serveur renvoie pour l'espace
    let introEnCours = null;

    async function api(chemin, methode, corps) {
        const r = await fetch(API + chemin, {
            method: methode || 'GET',
            headers: corps ? { 'Content-Type': 'application/json' } : undefined,
            body: corps ? JSON.stringify(corps) : undefined,
            cache: 'no-store'
        });
        const body = await r.json().catch(() => null);
        if (!r.ok) {
            // session expirée (ou accès suspendu) en cours de route
            if (r.status === 401 && donnees && !/^\/(connexion|lien)/.test(chemin)) sessionPerdue();
            const e = new Error((body && body.error) || ('Erreur ' + r.status));
            e.status = r.status;
            throw e;
        }
        return body;
    }
    const message = e => (e.status ? e.message : 'Serveur injoignable. Réessayez dans un instant.');

    /* ── formats : montants à l'euro (centimes seulement s'il y en a) ── */
    function eur(v) {
        const c = Math.round((parseFloat(v) || 0) * 100);
        const opts = c % 100 === 0 ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 };
        // espace insécable classique : l'espace fine n'existe pas dans toutes les polices
        return (c / 100).toLocaleString('fr-FR', opts).replace(/ /g, ' ') + ' €';
    }
    const versDate = iso => { const p = String(iso).slice(0, 10).split('-'); return new Date(+p[0], p[1] - 1, +p[2], 12); };
    const dateFr = iso => versDate(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const initiales = n => String(n || '').split(/[\s@._-]+/).filter(Boolean).map(p => p[0]).join('').slice(0, 2).toUpperCase();

    /* ── vues ── */
    const VUES = ['vAttente', 'vConnexion', 'vLien', 'vEspace'];
    function montrer(id) { VUES.forEach(v => { $('#' + v).hidden = v !== id; }); }
    function versConnexion(texteErreur) {
        fermerDialogues();
        donnees = null;
        $('#ecContenu').innerHTML = '<div class="bloc"><p class="charge">Chargement de vos affaires…</p></div>';
        ['ecAv', 'ecNom', 'ecClient'].forEach(id => { $('#' + id).textContent = ''; });
        $('#cErreur').textContent = texteErreur || '';
        montrer('vConnexion');
        $('#cMail').focus();
    }
    const sessionPerdue = () => versConnexion('Session expirée : reconnectez-vous.');

    /* ═══════════════ l'espace : une liste en trois groupes, la fiche à côté ═══════════════
       À valider (la décision du client) → À l'atelier (sans prix) → Terminées du
       mois choisi (leur HT remplit le forfait). En haut, la jauge du mois et les
       mois de l'année en cours. Les échanges avec Somépré vont dans les deux sens. */
    let choisie = null;     // 'v:id', 'a:id' ou 't:id'
    let detail = false;     // au téléphone : la fiche remplace la liste
    let moisChoisi = null;  // 'AAAA-MM' (null = le mois en cours)
    let vueArchives = false; // la liste des mois passés
    const aujourdhuiIso = () => {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };
    const quand = iso => new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const dateCourt = iso => versDate(iso).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
    // segments de la jauge : des bleus francs qui alternent, bien distincts du fond
    const TEINTES = ['#0A5FC0', '#3E8EE6', '#063F82', '#76B1F0'];
    const teinte = i => TEINTES[i % TEINTES.length];
    const cle = (g, x) => g + ':' + x.id;
    const groupes = d => ({
        v: d.enCours.filter(x => x.statut === 'envoye'),
        a: d.enCours.filter(x => x.statut === 'en_cours'),
        t: d.terminees
    });
    const nomMois = (iso, opts) => versDate(iso).toLocaleDateString('fr-FR', opts || { month: 'long' });

    function itemHTML(g, x, i) {
        let info;
        if (g === 'v') info = x.reponse === 'refuse' ? 'refusé' : (x.montantDevis != null ? eur(x.montantDevis) + ' HT' : '');
        else if (g === 'a') {
            info = x.demande && x.demande.etat === 'attente' ? '<b class="a-faire">date demandée</b>'
                : x.livraison ? 'livraison ' + dateCourt(x.livraison) : '<b class="a-faire">date à demander</b>';
        } else info = eur(x.montant);
        return '<button type="button" class="item" data-choix="' + esc(cle(g, x)) + '" aria-current="' + (cle(g, x) === choisie) + '">'
            + '<span class="item-l"><span class="ref">' + (g === 't' ? '<i class="pastille" style="background:' + teinte(i) + '"></i>' : '')
            + esc(x.ref) + '</span><small>' + info + '</small></span>'
            + (x.description ? '<span class="desc">' + esc(x.description) + '</span>' : '')
            + (g === 'a' && x.nonLus ? '<small class="item-neuf">' + x.nonLus + (x.nonLus > 1 ? ' nouveaux messages' : ' nouveau message') + ' de Somépré</small>'
                : g === 'a' && x.commentaires.length ? '<small class="item-com">' + x.commentaires.length + ' message' + (x.commentaires.length > 1 ? 's' : '') + '</small>' : '')
            + '</button>';
    }

    // La jauge du mois affiché : le dépassement reporté du mois précédent
    // (segment hachuré), puis un segment par affaire terminée du mois.
    function jaugeHaut(d) {
        const f = d.forfait;
        const mois = nomMois(d.mois, { month: 'long', year: 'numeric' });
        const moisPrec = new Date(versDate(d.mois).getFullYear(), versDate(d.mois).getMonth() - 1, 1).toLocaleDateString('fr-FR', { month: 'long' });
        const tete = '<div class="jh-l"><span class="jh-mois">' + (d.courant ? 'Forfait ' : 'Archives · ') + mois + '</span>'
            + '<span class="jh-val"><b>' + eur(d.encours) + '</b>' + (f ? '<span> / ' + eur(f.montant) + ' HT</span>' : '<span> HT</span>') + '</span>'
            + (d.courant
                ? (d.archives.length ? '<button type="button" class="btn btn-sm jh-bouton" data-archives>Archives</button>' : '')
                : '<button type="button" class="btn btn-sm jh-bouton" data-mois-courant>‹ Mois en cours</button>') + '</div>';
        let barre = '';
        if (f) {
            const echelle = Math.max(f.montant, d.encours);   // en dépassement, la limite du forfait reste marquée
            const report = d.report > 0 ? '<i class="report" style="--w:' + (d.report / echelle * 100).toFixed(2) + '%" title="Report de '
                + moisPrec + ' · ' + eur(d.report) + '"></i>' : '';
            const segments = d.terminees.map((x, i) => '<i class="' + (cle('t', x) === choisie ? 'on' : '') + '" style="--w:'
                + (x.montant / echelle * 100).toFixed(2) + '%;background:' + teinte(i) + '" title="' + esc(x.ref) + ' · ' + eur(x.montant) + '"></i>').join('');
            const limite = d.encours > f.montant ? '<span class="limite" style="left:' + (f.montant / echelle * 100).toFixed(2) + '%"></span>' : '';
            barre = '<div class="barre" role="meter" aria-label="Forfait utilisé" aria-valuemin="0" aria-valuemax="' + f.montant
                + '" aria-valuenow="' + d.encours + '">' + report + segments + limite + '</div>';
        }
        const pied = (d.report > 0 ? '<span class="jh-report"><i></i>Report de ' + moisPrec + ' : ' + eur(d.report) + '</span>' : '')
            + (d.depasse > 0 ? '<span class="jh-dep">Dépassement ' + eur(d.depasse) + (d.courant ? ', reporté sur le mois suivant' : ', reporté') + '</span>' : '');
        return '<section class="bloc jauge-haut' + (f && d.encours > f.montant ? ' depasse' : '') + '">' + tete + barre
            + (pied ? '<div class="jh-pied">' + pied + '</div>' : '') + '</section>';
    }

    // Les archives : un mois par ligne, depuis le début de l'historique
    function archivesHTML(d) {
        const f = d.forfait;
        return '<section class="bloc archives"><div class="ar-h"><h2>Archives</h2>'
            + '<button type="button" class="btn btn-sm" data-mois-courant>‹ Mois en cours</button></div>'
            + '<ul class="ar-liste">' + d.archives.map(m => {
                const p = f ? Math.min(100, m.cumul / f.montant * 100) : 0;
                return '<li><button type="button" class="ar-mois' + (m.depasse > 0 ? ' dep' : '') + '" data-mois="' + m.mois.slice(0, 7) + '">'
                    + '<span class="ar-nom">' + nomMois(m.mois, { month: 'long', year: 'numeric' }) + '</span>'
                    + '<span class="ar-det">' + m.nb + (m.nb > 1 ? ' affaires terminées' : ' affaire terminée')
                    + (m.report > 0 ? ' · report ' + eur(m.report) : '') + (m.depasse > 0 ? ' · dépassement ' + eur(m.depasse) : '') + '</span>'
                    + '<span class="ar-val">' + eur(m.cumul) + (f ? ' / ' + eur(f.montant) : '') + '</span>'
                    + (f ? '<span class="ar-barre"><i style="width:' + p.toFixed(1) + '%"></i></span>' : '') + '</button></li>';
            }).join('') + '</ul></section>';
    }

    function listeHTML(d) {
        const G = groupes(d);
        return [
            ['v', 'À valider', 'votre décision', 'Aucun devis en attente'],
            ['a', 'À l’atelier', 'sans prix', 'Rien à l’atelier pour le moment'],
            ['t', 'Terminées en ' + nomMois(d.mois), 'dans le forfait', 'Aucune affaire terminée ce mois-là']
        ].filter(([g]) => d.courant || g === 't').map(([g, titre, sous, vide]) => {
            const l = G[g];
            const tete = '<div class="g-h"><b>' + titre + '</b><span class="g-n">' + l.length + '</span><small>' + sous + '</small></div>';
            return '<section class="groupe g-' + g + '">' + tete
                + (l.length ? '<div class="items">' + l.map((x, i) => itemHTML(g, x, i)).join('') + '</div>' : '<p class="g-vide">' + vide + '</p>')
                + '</section>';
        }).join('');
    }

    const chronoHTML = etapes => '<ol class="chrono">' + etapes.map(e => '<li' + (e[2] ? ' class="futur"' : '') + '>' + e[0]
        + (e[1] ? '<small>' + e[1] + '</small>' : '') + '</li>').join('') + '</ol>';

    // Livraison d'une affaire à l'atelier : date estimée, demande du client, réponse de Somépré
    function livraisonHTML(x) {
        const dm = x.demande;
        const formulaire = (titre, sous) => '<form class="action a" data-date-form="' + esc(x.id) + '"><div><b>' + titre + '</b><small>' + sous + '</small></div>'
            + '<input class="in" type="date" min="' + aujourdhuiIso() + '" aria-label="Date de livraison souhaitée" required>'
            + '<button type="submit" class="btn btn-arc">Envoyer la demande</button></form>';
        if (dm && dm.etat === 'attente') {
            return '<div class="action attente"><div><b>Votre demande : livraison le ' + dateFr(dm.date) + '</b><small>En attente de la réponse de Somépré'
                + (x.livraison ? ' · livraison prévue le ' + dateFr(x.livraison) : '') + '</small></div></div>';
        }
        let etat = '';
        if (dm && dm.etat === 'confirmee') etat = '<small class="rep ok">Votre date a été confirmée</small>';
        if (dm && dm.etat === 'refusee') etat = '<small class="rep non">Votre demande du ' + dateFr(dm.date) + ' n’a pas pu être retenue</small>';
        if (dm && dm.etat === 'contre') etat = '<small class="rep contre">Somépré vous propose cette date (vous aviez demandé le ' + dateFr(dm.date) + ')</small>';
        if (!x.livraison) return formulaire('Pas encore de date de livraison', 'Demandez la date qui vous arrange : Somépré confirme ou vous propose une date') + etat;
        return '<div class="action a"><div><b>Livraison estimée le ' + dateFr(x.livraison) + '</b>' + (etat || '<small>Date prévue par Somépré</small>') + '</div>'
            + '<button type="button" class="lien" data-autre-date="' + esc(x.id) + '">Demander une autre date</button></div>'
            + '<div data-autre-form="' + esc(x.id) + '" hidden>' + formulaire('Autre date souhaitée', 'Somépré confirme ou vous propose une date') + '</div>';
    }

    // Les échanges avec Somépré, dans les deux sens
    function echangesHTML(x) {
        return '<div class="echanges"><h3>Échanges avec Somépré</h3>'
            + (x.commentaires.length ? '<ul class="fil">' + x.commentaires.map(c => '<li class="' + (c.deSomepre ? 'eux' : 'nous') + '">'
                + '<span class="com-t">' + esc(c.deSomepre ? 'Somépré' : c.auteur) + ' · ' + quand(c.date)
                + (c.mien ? '<button type="button" class="com-suppr" data-suppr-com="' + esc(c.id) + '">Supprimer</button>' : '')
                + '</span><p>' + esc(c.texte) + '</p></li>').join('') + '</ul>' : '<p class="g-vide">Aucun message pour le moment.</p>')
            + '<form class="saisie-com" data-com-form="' + esc(x.id) + '"><textarea class="in" rows="3" maxlength="1000" aria-label="Message à Somépré sur '
            + esc(x.ref) + '" placeholder="Écrire à Somépré…"></textarea>'
            + '<div><button type="submit" class="btn btn-arc btn-sm">Envoyer</button></div></form></div>';
    }

    function ficheHTML(d) {
        if (!choisie) return '<p class="charge">Aucune affaire pour le moment.</p>';
        const [g, id] = choisie.split(':');
        const x = groupes(d)[g].find(y => String(y.id) === id);
        if (!x) return '';
        const etiquette = { v: '<span class="pill p-devis">À valider</span>', a: '<span class="pill p-cours">À l’atelier</span>', t: '<span class="pill p-fini">Terminée</span>' };
        let corps;
        if (g === 'v') {
            const refuse = x.reponse === 'refuse';
            corps = '<div class="action' + (refuse ? ' t' : ' v') + '"><div><b>' + (refuse ? 'Devis refusé'
                    : 'Devis à valider' + (x.montantDevis != null ? ' : ' + eur(x.montantDevis) + ' HT' : '')) + '</b>'
                + '<small>' + (refuse ? 'Somépré a bien reçu votre réponse' : x.delai ? 'Délai ' + esc(x.delai) + ' après validation' : '') + '</small></div>'
                + (x.lien && !refuse ? '<a class="btn btn-v" href="' + esc(x.lien) + '" target="_blank" rel="noopener">Voir et valider le devis</a>' : '') + '</div>'
                + chronoHTML([['Devis envoyé', x.devisLe ? dateFr(x.devisLe) : ''], ['Votre réponse', refuse ? 'refusé' : 'en attente', !refuse],
                              ['À l’atelier', '', 1], ['Livraison', '', 1]])
                + echangesHTML(x);
        } else if (g === 'a') {
            corps = livraisonHTML(x)
                + chronoHTML([['Commande validée', x.debut ? dateFr(x.debut) : ''], ['À l’atelier', 'en cours'],
                              ['Livraison', x.livraison ? dateFr(x.livraison) : 'date à fixer', 1]])
                + echangesHTML(x);
        } else {
            const f = d.forfait;
            // le récap de l'affaire terminée, comme la synthèse de Somépré : main-d'œuvre, achats, prix de vente
            corps = '<div class="recap">'
                + '<div class="rc"><span>Main-d’œuvre HT</span><b>' + eur(x.mainOeuvre) + '</b></div>'
                + '<div class="rc"><span>Achats &amp; fournitures HT</span><b>' + eur(x.achats) + '</b></div>'
                + '<div class="rc prix"><span>Prix de vente HT</span><b>' + eur(x.montant) + '</b>'
                + (f ? '<small>' + Math.round(x.montant / f.montant * 100) + ' % du forfait</small>' : '') + '</div></div>'
                + chronoHTML([['À l’atelier', ''], ['Terminée', dateFr(x.fin)]]);
        }
        return '<button type="button" class="retour" data-retour>‹ Toutes les affaires</button>'
            + '<div class="fiche-t">' + etiquette[g] + '<h2>' + esc(x.ref) + '</h2>'
            + (x.description ? '<p class="desc">' + esc(x.description) + '</p>' : '') + '</div>' + corps;
    }

    function rendreEspace(d) {
        $('#ecAv').textContent = initiales(d.moi.nom || d.moi.email);
        $('#ecNom').textContent = d.moi.nom || d.moi.email;
        $('#ecClient').textContent = d.client.nom;
        if (vueArchives && d.courant) { $('#ecContenu').innerHTML = archivesHTML(d); return; }
        const G = groupes(d);
        const toutes = (d.courant ? ['v', 'a', 't'] : ['t']).flatMap(g => G[g].map(x => cle(g, x)));
        if (!toutes.includes(choisie)) choisie = toutes[0] || null;
        $('#ecContenu').innerHTML = jaugeHaut(d) + '<div class="c-grille' + (detail ? ' detail' : '') + '">'
            + '<nav class="liste" aria-label="Vos affaires">' + listeHTML(d) + '</nav>'
            + '<section class="fiche bloc" aria-live="polite">' + ficheHTML(d) + '</section></div>';
        marquerLus();
    }
    // les messages de Somépré de l'affaire ouverte sont vus
    function marquerLus() {
        if (!choisie || !choisie.startsWith('a:') && !choisie.startsWith('v:')) return;
        const x = donnees.enCours.find(y => String(y.id) === choisie.split(':')[1]);
        if (!x || !x.nonLus) return;
        x.nonLus = 0;
        api('/messages/lu', 'POST', { affaireId: x.id }).catch(() => { /* rattrapé au prochain chargement */ });
    }
    // les segments de la jauge se posent (animés à l'arrivée dans l'espace)
    function remplirJauge(sansAnimation) {
        const poser = () => $$('.barre i').forEach(i => {
            if (sansAnimation) i.style.transition = 'none';
            i.style.width = i.style.getPropertyValue('--w');
        });
        if (sansAnimation) poser();
        else requestAnimationFrame(() => requestAnimationFrame(poser));
    }
    function rerendre() { rendreEspace(donnees); remplirJauge(true); }

    // un seul jeu d'écouteurs pour tout le contenu de l'espace
    $('#ecContenu').addEventListener('click', ev => {
        // archives : la liste des mois, un mois, retour au mois en cours
        if (ev.target.closest('[data-archives]')) { vueArchives = true; detail = false; rerendre(); window.scrollTo(0, 0); return; }
        const mois = ev.target.closest('[data-mois]');
        if (mois || ev.target.closest('[data-mois-courant]')) {
            moisChoisi = mois ? mois.dataset.mois : null;
            vueArchives = false;
            detail = false;
            choisie = null;
            charger().then(() => { remplirJauge(); window.scrollTo(0, 0); }, erreurChargement);
            return;
        }
        const item = ev.target.closest('[data-choix]');
        if (item) {
            choisie = item.dataset.choix;
            detail = true;
            rerendre();
            if (window.matchMedia('(max-width:860px)').matches) window.scrollTo(0, 0);
            return;
        }
        if (ev.target.closest('[data-retour]')) { detail = false; rerendre(); return; }
        const autre = ev.target.closest('[data-autre-date]');
        if (autre) {
            autre.hidden = true;
            const z = $('[data-autre-form="' + autre.dataset.autreDate + '"]');
            z.hidden = false;
            z.querySelector('input').focus();
            return;
        }
        // supprimer un de ses messages : un second clic confirme
        const suppr = ev.target.closest('[data-suppr-com]');
        if (suppr) {
            if (!suppr.classList.contains('confirmer')) {
                suppr.classList.add('confirmer');
                suppr.textContent = 'Confirmer la suppression';
                return;
            }
            suppr.disabled = true;
            api('/commentaire/' + encodeURIComponent(suppr.dataset.supprCom), 'DELETE')
                .then(() => charger()).then(() => remplirJauge(true))
                .catch(e => { suppr.disabled = false; suppr.textContent = message(e); });
        }
    });
    $('#ecContenu').addEventListener('submit', async ev => {
        const f = ev.target;
        ev.preventDefault();
        const champ = f.querySelector('textarea, input');
        const btn = f.querySelector('button[type="submit"]');
        const valeur = champ.value.trim();
        if (!valeur) { champ.focus(); return; }
        btn.disabled = true;
        try {
            if (f.dataset.comForm) await api('/commentaire', 'POST', { affaireId: f.dataset.comForm, texte: valeur });
            else await api('/livraison', 'PUT', { affaireId: f.dataset.dateForm, date: valeur });
            await charger();
            remplirJauge(true);
        } catch (e) {
            btn.disabled = false;
            champ.setCustomValidity(message(e));
            champ.reportValidity();
            champ.addEventListener('input', () => champ.setCustomValidity(''), { once: true });
        }
    });

    async function charger() {
        const d = await api('/moi' + (moisChoisi ? '?mois=' + encodeURIComponent(moisChoisi) : ''));
        donnees = d;
        rendreEspace(d);
        return d;
    }
    function erreurChargement(e) {
        $('#ecContenu').innerHTML = '<div class="bloc"><p class="charge">' + esc(message(e))
            + ' <button type="button" class="btn btn-sm" id="btnReessayer">Réessayer</button></p></div>';
        $('#btnReessayer').addEventListener('click', () => charger().then(remplirJauge, erreurChargement));
    }

    // Mise à jour toute seule (réponses de Somépré, avancement) toutes les 20 s,
    // sans gêner une saisie en cours
    setInterval(async () => {
        if ($('#vEspace').hidden || document.visibilityState !== 'visible' || introEnCours) return;
        const actif = document.activeElement;
        if (actif && /^(INPUT|TEXTAREA|SELECT)$/.test(actif.tagName)) return;
        if ($$('#ecContenu textarea, #ecContenu input').some(c => c.value)) return;
        if ($$('[data-autre-form]').some(z => !z.hidden)) return;
        try {
            const d = await api('/moi' + (moisChoisi ? '?mois=' + encodeURIComponent(moisChoisi) : ''));
            if (JSON.stringify(d) === JSON.stringify(donnees)) return;
            const scroll = window.scrollY;
            donnees = d;
            rendreEspace(d);
            remplirJauge(true);
            window.scrollTo(0, scroll);
        } catch (e) { /* réessaie au prochain passage */ }
    }, 20000);

    // Entrée dans l'espace : la cinématique se joue pendant que les affaires se chargent
    function entrer(depuis) {
        try { sessionStorage.setItem('espace_intro', '1'); } catch (e) { /* sans stockage */ }
        const chargement = charger().catch(e => e);
        jouerIntro(depuis, () => { window.scrollTo(0, 0); montrer('vEspace'); }, async () => {
            const r = await chargement;
            if (r instanceof Error) { if (r.status !== 401) erreurChargement(r); }
            else remplirJauge();
        });
    }

    /* ═══════════════ connexion ═══════════════ */
    $$('[data-oeil]').forEach(b => b.addEventListener('click', () => {
        const i = $('#' + b.dataset.oeil), voir = i.type === 'password';
        i.type = voir ? 'text' : 'password';
        b.textContent = voir ? 'Masquer' : 'Afficher';
    }));
    $('#btnOubli').addEventListener('click', () => {
        const o = $('#cOubli');
        o.hidden = !o.hidden;
        $('#btnOubli').setAttribute('aria-expanded', String(!o.hidden));
    });
    $('#fConnexion').addEventListener('submit', async ev => {
        ev.preventDefault();
        const err = $('#cErreur'), email = $('#cMail').value.trim(), mdp = $('#cMdp').value;
        err.textContent = '';
        if (!email || !mdp) { err.textContent = 'Indiquez votre e-mail et votre mot de passe.'; return; }
        const btn = $('#btnConnexion');
        btn.disabled = true;
        try {
            await api('/connexion', 'POST', { email: email, mdp: mdp });
            $('#cMdp').value = '';
            entrer(btn);
        } catch (e) {
            err.textContent = message(e);
        } finally {
            btn.disabled = false;
        }
    });

    /* ═══════════════ lien d'invitation / de nouveau mot de passe ═══════════════ */
    let jetonLien = null;
    const oublierLien = () => history.replaceState(null, '', window.location.pathname + window.location.search);
    async function ouvrirLien(jeton) {
        jetonLien = jeton;
        try {
            const info = await api('/lien', 'POST', { jeton: jeton });
            $('#lTitre').textContent = info.invitation ? 'Bienvenue ' + info.nom : 'Nouveau mot de passe';
            $('#lSous').textContent = info.client + ' · ' + info.email;
            $('#fLien').hidden = false;
            $('#lInvalide').hidden = true;
            montrer('vLien');
            $('#lMdp').focus();
        } catch (e) {
            if (e.status === 404) oublierLien();
            $('#fLien').hidden = true;
            $('#lInvalide').hidden = false;
            $('#lInvalideTexte').textContent = message(e);
            montrer('vLien');
        }
    }
    $('#fLien').addEventListener('submit', async ev => {
        ev.preventDefault();
        const m1 = $('#lMdp').value, m2 = $('#lMdp2').value, err = $('#lErreur');
        err.textContent = '';
        if (m1.length < 8) { err.textContent = 'Le mot de passe doit faire au moins 8 caractères.'; return; }
        if (m1 !== m2) { err.textContent = 'Les deux saisies ne correspondent pas.'; return; }
        const btn = $('#btnLien');
        btn.disabled = true;
        try {
            await api('/lien/valider', 'POST', { jeton: jetonLien, mdp: m1 });
            oublierLien();
            $('#lMdp').value = ''; $('#lMdp2').value = '';
            entrer(btn);
        } catch (e) {
            err.textContent = message(e);
        } finally {
            btn.disabled = false;
        }
    });
    $('#btnVersConnexion').addEventListener('click', () => versConnexion());

    /* ═══════════════ fenêtres : Mon compte ═══════════════ */
    let focusAvant = null;
    function ouvrirDialogue(id) {
        focusAvant = document.activeElement;
        $('#' + id).hidden = false;
    }
    function fermerDialogues() {
        const ouverte = $$('.voile').some(v => !v.hidden);
        $$('.voile').forEach(v => { v.hidden = true; });
        if (ouverte && focusAvant && document.contains(focusAvant)) focusAvant.focus();
    }
    $$('[data-ferme]').forEach(b => b.addEventListener('click', fermerDialogues));
    $$('.voile').forEach(v => v.addEventListener('click', e => { if (e.target === v) fermerDialogues(); }));
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        if (introEnCours) introEnCours.sortir();
        else fermerDialogues();
    });

    $('#btnCompte').addEventListener('click', () => {
        if (!donnees) return;
        $('#dAv').textContent = initiales(donnees.moi.nom || donnees.moi.email);
        $('#dNom').textContent = (donnees.moi.nom ? donnees.moi.nom + ' · ' : '') + donnees.client.nom;
        $('#dMail').textContent = donnees.moi.email;
        ['m0', 'm1', 'm2'].forEach(id => { $('#' + id).value = ''; });
        $('#mErreur').textContent = ''; $('#mOk').textContent = '';
        ouvrirDialogue('dlgCompte');
        $('#m0').focus();
    });
    $('#fMdp').addEventListener('submit', async ev => {
        ev.preventDefault();
        const m0 = $('#m0').value, m1 = $('#m1').value, m2 = $('#m2').value;
        const err = $('#mErreur'), ok = $('#mOk');
        err.textContent = ''; ok.textContent = '';
        if (!m0) { err.textContent = 'Indiquez votre mot de passe actuel.'; return; }
        if (m1.length < 8) { err.textContent = 'Le nouveau mot de passe doit faire au moins 8 caractères.'; return; }
        if (m1 !== m2) { err.textContent = 'Les deux saisies ne correspondent pas.'; return; }
        try {
            await api('/mot-de-passe', 'POST', { actuel: m0, nouveau: m1 });
            ['m0', 'm1', 'm2'].forEach(id => { $('#' + id).value = ''; });
            ok.textContent = 'Mot de passe modifié. Vos autres appareils sont déconnectés.';
        } catch (e) { err.textContent = message(e); }
    });
    $('#btnDeconnexion').addEventListener('click', async () => {
        try { await api('/deconnexion', 'POST'); } catch (e) { /* la session expirera d'elle-même */ }
        versConnexion();
    });

    /* ═══════════════ cinématique de connexion (celle de l'atelier) ═══════════════
       Le noir s'ouvre depuis le bouton cliqué ; à la sortie, le logo de
       l'animation se pose exactement sur celui de l'en-tête de l'espace. */
    const intro = $('#intro');
    const ilLogo = intro.querySelector('.il-logo');
    const disque = intro.querySelector('.il-disque');
    const dents = intro.querySelector('.il-dents');
    const engr = intro.querySelector('.il-engrenage');
    const canvas = $('#introEtincelles');
    const ctx = canvas.getContext('2d');
    // géométrie de la toile des calques (933 x 240)
    const LAME = { x: 0.215627, y: 0.485375 }, R_O = 64.5 / 933;
    const MOT = { x: 6 / 933, y: 6 / 240, w: 921 / 933 };
    // rotation : montée en régime puis arrêt pile sur un nombre entier de tours
    const T = { debut: 200, arret: 2750, allume: 1350, slogan: 2150, refroidi: 2250, sous: 2500, sortie: 3400 };
    const TOURS_LAME = 7, TOURS_ENGRENAGE = -11;
    const lisse = p => p * p * (3 - 2 * p);
    const vitesse = p => 6 * p * (1 - p);   // dérivée de lisse
    intro.addEventListener('click', () => { if (introEnCours) introEnCours.sortir(); });

    function jouerIntro(depuis, basculer, apres) {
        const reduit = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const st = introEnCours = { sortie: false, fini: false, timers: [], sparks: [], reliquat: 0, W: 0, H: 0,
            dpr: Math.min(window.devicePixelRatio || 1, 2) };
        intro.removeAttribute('style');
        ilLogo.removeAttribute('style');
        [disque, dents, engr].forEach(e => e.removeAttribute('style'));
        intro.className = 'entree';
        const b = depuis.getBoundingClientRect();
        intro.style.setProperty('--cx', (b.left + b.width / 2) + 'px');
        intro.style.setProperty('--cy', (b.top + b.height / 2) + 'px');
        document.documentElement.classList.add('intro-active');
        intro.hidden = false;
        void intro.offsetWidth;
        intro.classList.replace('entree', 'ouvre');
        st.timers.push(setTimeout(() => intro.classList.remove('ouvre'), 700));
        intro.querySelector('.intro-passer').focus({ preventScroll: true });

        function centreLame() {
            const r = ilLogo.getBoundingClientRect();
            return { x: r.left + LAME.x * r.width, y: r.top + LAME.y * r.height, r: R_O * r.width };
        }
        function dimensionner() {
            st.W = window.innerWidth; st.H = window.innerHeight;
            canvas.width = st.W * st.dpr; canvas.height = st.H * st.dpr;
            ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
            const c = centreLame();
            intro.style.setProperty('--fx', c.x + 'px');
            intro.style.setProperty('--fy', c.y + 'px');
        }
        dimensionner();
        window.addEventListener('resize', dimensionner);

        function projeter(x, y, n, force, dir, ecart) {
            for (let i = 0; i < n; i++) {
                const a = dir === undefined ? Math.random() * Math.PI * 2 : dir + (Math.random() - 0.5) * (ecart || 0.9);
                const v = force * (0.45 + Math.random() * 0.8);
                st.sparks.push({ x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
                    vie: 1, duree: 0.35 + Math.random() * 0.8, large: 0.7 + Math.random() * 1.5 });
            }
        }
        function dessiner(dt) {
            ctx.globalCompositeOperation = 'source-over';
            ctx.clearRect(0, 0, st.W, st.H);
            ctx.globalCompositeOperation = 'lighter';
            for (let i = st.sparks.length - 1; i >= 0; i--) {
                const e = st.sparks[i];
                e.vy += 1100 * dt;                 // gravité
                e.vx *= 0.986; e.vy *= 0.986;
                e.x += e.vx * dt; e.y += e.vy * dt;
                e.vie -= dt / e.duree;
                if (e.vie <= 0 || e.y > st.H + 20) { st.sparks.splice(i, 1); continue; }
                // blanc-jaune au départ, orange en refroidissant
                ctx.strokeStyle = 'hsla(' + (22 + 30 * e.vie) + ',100%,' + (55 + 40 * e.vie) + '%,' + Math.min(1, e.vie * 1.4) + ')';
                ctx.lineWidth = e.large * (0.4 + e.vie);
                ctx.beginPath();
                ctx.moveTo(e.x - e.vx * dt * 2, e.y - e.vy * dt * 2);
                ctx.lineTo(e.x, e.y);
                ctx.stroke();
            }
        }
        function terminer() {
            if (st.fini) return;
            st.fini = true;
            st.timers.forEach(clearTimeout);
            window.removeEventListener('resize', dimensionner);
            intro.hidden = true;
            intro.className = '';
            document.documentElement.classList.remove('intro-active');
            introEnCours = null;
            if (apres) apres();
        }
        function sortir() {
            if (st.sortie) return;
            st.sortie = true;
            st.timers.forEach(clearTimeout);
            st.timers = [setTimeout(() => intro.classList.add('fondu'), reduit ? 0 : 780),
                         setTimeout(terminer, reduit ? 450 : 1080)];
            intro.classList.remove('entree', 'ouvre');
            intro.classList.add('apparait', 'texte', 'refroidi');
            try {
                basculer();
                // départ : la boîte du logo sans sa transformation en cours
                const sc = ilLogo.offsetParent.getBoundingClientRect();
                const dw = ilLogo.offsetWidth, dh = ilLogo.offsetHeight;
                const gx = sc.left + ilLogo.offsetLeft, gy = sc.top + ilLogo.offsetTop;
                const cible = reduit ? null : $('#ecLogo').getBoundingClientRect();
                if (cible && cible.width && cible.bottom > 0 && cible.top < window.innerHeight) {
                    const s = cible.width / (MOT.w * dw);
                    ilLogo.style.transformOrigin = '0 0';
                    ilLogo.style.transform = 'translate(' + (cible.left - gx - s * MOT.x * dw) + 'px,'
                        + (cible.top - gy - s * MOT.y * dh) + 'px) scale(' + s + ')';
                    intro.style.setProperty('--cx', (cible.left + cible.width / 2) + 'px');
                    intro.style.setProperty('--cy', (cible.top + cible.height / 2) + 'px');
                    intro.style.setProperty('--rfin', (cible.width * 0.62) + 'px');
                }
            } catch (e) { /* l'écran se referme quand même */ }
            intro.classList.add('sortie');
        }
        st.sortir = sortir;

        if (reduit) {
            intro.classList.add('apparait', 'texte', 'slogan', 'atelier');
            st.timers.push(setTimeout(sortir, 1200));
            return;
        }
        [[120, 'apparait'], [T.allume - 300, 'chaud'], [T.allume, 'allume'], [T.allume, 'texte'],
         [T.slogan, 'slogan'], [T.sous, 'atelier']]
            .forEach(e => st.timers.push(setTimeout(() => intro.classList.add(e[1]), e[0])));
        st.timers.push(setTimeout(() => {
            const c = centreLame();
            intro.style.setProperty('--fx', c.x + 'px');
            intro.style.setProperty('--fy', c.y + 'px');
            projeter(c.x, c.y, Math.min(150, st.W / 4), 700);
            if (navigator.vibrate) { try { navigator.vibrate(18); } catch (e) { /* sans vibreur */ } }
        }, T.allume));
        st.timers.push(setTimeout(() => { intro.classList.add('refroidi'); intro.classList.remove('chaud'); }, T.refroidi));
        st.timers.push(setTimeout(sortir, T.sortie));

        const t0 = performance.now();
        let avant = t0;
        function image(now) {
            if (st.fini) return;
            const t = now - t0, dt = Math.min(0.05, Math.max(0, (now - avant) / 1000));
            avant = now;
            const p = st.sortie ? 1 : Math.max(0, Math.min(1, (t - T.debut) / (T.arret - T.debut)));
            const aLame = 360 * TOURS_LAME * lisse(p);
            dents.style.transform = disque.style.transform = 'rotate(' + aLame + 'deg)';
            // reflets fixes : le dégradé tourne en sens inverse de la lame
            disque.style.setProperty('--a', (-aLame) + 'deg');
            engr.style.transform = 'rotate(' + (360 * TOURS_ENGRENAGE * lisse(p)) + 'deg)';
            // étincelles de découpe, au bas du O, projetées dans le sens de rotation
            const v = vitesse(p);
            if (v > 0.25 && !st.sortie) {
                const c = centreLame();
                st.reliquat += v * 420 * dt;
                const n = Math.floor(st.reliquat);
                st.reliquat -= n;
                for (let i = 0; i < n; i++) {
                    const phi = Math.PI * (0.48 + Math.random() * 0.16);
                    projeter(c.x + Math.cos(phi) * c.r, c.y + Math.sin(phi) * c.r, 1,
                             (260 + 520 * v) * Math.max(0.6, c.r / 45), phi + Math.PI / 2, 0.7);
                }
            }
            dessiner(dt);
            requestAnimationFrame(image);
        }
        requestAnimationFrame(image);
    }

    /* ═══════════════ démarrage ═══════════════ */
    (async function init() {
        const lien = /(?:^#|&)lien=([^&]+)/.exec(window.location.hash);
        if (lien) { await ouvrirLien(decodeURIComponent(lien[1])); return; }
        try {
            await charger();
            // déjà connecté : la cinématique se joue aussi à l'ouverture du portail
            // (une fois par onglet, comme dans l'atelier)
            let dejaVue = false;
            try { dejaVue = !!sessionStorage.getItem('espace_intro'); sessionStorage.setItem('espace_intro', '1'); } catch (e) { /* sans stockage */ }
            if (dejaVue) { montrer('vEspace'); remplirJauge(); return; }
            jouerIntro($('#vAttente .logo-somepre'), () => { window.scrollTo(0, 0); montrer('vEspace'); }, () => remplirJauge());
        } catch (e) {
            versConnexion(e.status === 401 ? '' : message(e));
        }
    })();
})();
