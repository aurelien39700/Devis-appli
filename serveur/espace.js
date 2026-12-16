// Espace client : un client suit ses affaires et la jauge de son forfait de
// maintenance, sans jamais voir le détail du pointage (heures, postes,
// personnes). Plus, côté atelier (admin), la gestion de ces accès.
//
// - Affaires en cours : sans prix, avec la date de livraison estimée. Sans
//   date, le client peut en indiquer une (elle devient la date de livraison
//   de l'affaire, marquée « indiquée par le client »).
// - Affaires terminées ce mois-ci (heure de Paris) : avec leur montant HT ;
//   leur somme remplit la jauge du forfait. Montant = le devis s'il est
//   chiffré, sinon le prix de vente réel (heures x taux x coefficient +
//   achats), par le même calcul que la fiche affaire (calculerSynthese).
const db = require('../db');
const repo = require('../db/repo');
const securite = require('./securite');

const FUSEAU = 'Europe/Paris';
const JOUR = 864e5;
const DUREE_LIEN = { invitation: 7 * JOUR, mdp: 2 * JOUR };
const MDP_MIN = 8;
const MAX_FORFAIT = 10000000;

const emailValide = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;
const arrondi = v => Math.round((parseFloat(v) || 0) * 100) / 100;
const dateIso = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !isNaN(new Date(v + 'T12:00:00'));

// Début du mois en cours (heure de Paris), au format AAAA-MM-01
async function debutDuMois() {
    const { rows } = await db.query(
        `SELECT to_char(date_trunc('month', now() AT TIME ZONE '${FUSEAU}'), 'YYYY-MM-DD') AS d`);
    return rows[0].d;
}

// Affaires terminées des clients donnés depuis une date (heure de Paris), avec
// leur montant HT. Date de fin : celle enregistrée au passage en « terminée » ;
// pour les affaires terminées avant cette version, la date de la dernière saisie.
async function termineesDepuis(clientIds, calculerSynthese, depuis) {
    const { rows } = await db.query(
        `SELECT a.id, to_char(fin AT TIME ZONE '${FUSEAU}', 'YYYY-MM-DD') AS fin
         FROM (SELECT a.id, a.client_id,
                      COALESCE(a.terminee_le, (SELECT max(e.date) FROM entries e WHERE e.affaire_id = a.id)) AS fin
               FROM affaires a
               WHERE a.client_id = ANY($1) AND a.statut IN ('terminee', 'archivee')) a
         WHERE (fin AT TIME ZONE '${FUSEAU}')::date >= $2::date`,
        [clientIds, depuis]);
    if (!rows.length) return [];
    const ids = rows.map(r => r.id);
    const [affaires, devis, entries, postes, achats] = await Promise.all([
        repo.listAffaires('WHERE id = ANY($1)', [ids]),
        repo.listDevis('WHERE d.affaire_id = ANY($1)', [ids]),
        repo.listEntries('WHERE e.affaire_id = ANY($1)', [ids]),
        repo.listPostes(),
        Promise.all(ids.map(id => repo.listAchatsAffaire(id)))
    ]);
    return affaires.map(a => {
        const d = devis.find(x => x.affaireId === a.id) || null;
        const s = calculerSynthese({ affaires: [a], devis: d ? [d] : [], postes,
            achatsReels: achats[ids.indexOf(a.id)], entries: entries.filter(e => e.affaireId === a.id) }, a.id);
        const chiffre = d && (s.totaux.budgetHeures > 0 || s.totaux.budgetAchats > 0);
        return {
            id: a.id, clientId: a.clientId, ref: a.name, description: a.description || '',
            fin: rows.find(r => r.id === a.id).fin,
            // le prix fixé à la main par Somépré a toujours le dessus
            montant: arrondi(a.prixManuel != null ? a.prixManuel : chiffre ? s.totaux.prixDevis : s.totaux.prixReel),
            // achats et fournitures compris dans ce prix (le reste est la main-d'oeuvre, marge comprise)
            achats: arrondi(a.prixManuel == null && chiffre ? s.totaux.budgetAchats : s.totaux.reelAchats)
        };
    }).map(t => Object.assign(t, { mainOeuvre: arrondi(t.montant - t.achats) }))
      .sort((x, y) => String(y.fin).localeCompare(String(x.fin)));
}
const somme = liste => arrondi(liste.reduce((t, a) => t + a.montant, 0));

// La situation d'un client mois par mois, depuis le début de son historique
// (réglé par Somépré ; à défaut le mois en cours) : chaque mois cumule les
// affaires terminées et le dépassement reporté du mois précédent.
const MAX_MOIS = 60;
async function situationClient(clientId, calculerSynthese) {
    const { rows: [c] } = await db.query(
        `SELECT name, forfait_mensuel, historique_debut,
                to_char(now() AT TIME ZONE '${FUSEAU}', 'YYYY-MM-DD') AS aujourdhui
         FROM clients WHERE id = $1`, [clientId]);
    if (!c) return null;
    const forfait = c.forfait_mensuel > 0 ? arrondi(c.forfait_mensuel) : null;
    const courant = c.aujourdhui.slice(0, 7);
    let debut = c.historique_debut && c.historique_debut <= c.aujourdhui ? c.historique_debut : courant + '-01';
    // au plus 5 ans d'historique
    const [ac, mc] = courant.split('-').map(Number);
    const limite = new Date(Date.UTC(ac, mc - 1 - (MAX_MOIS - 1), 1)).toISOString().slice(0, 10);
    if (debut < limite) debut = limite;
    const terminees = await termineesDepuis([clientId], calculerSynthese, debut);
    const mois = [];
    let report = 0;
    let [a, m] = debut.slice(0, 7).split('-').map(Number);
    for (;;) {
        const cle = a + '-' + String(m).padStart(2, '0');
        const liste = terminees.filter(t => t.fin.slice(0, 7) === cle);
        const total = somme(liste);
        const cumul = arrondi(report + total);
        const depasse = forfait ? arrondi(Math.max(0, cumul - forfait)) : 0;
        mois.push({ mois: cle + '-01', report: report, total: total, cumul: cumul, depasse: depasse, terminees: liste });
        report = depasse;
        if (cle === courant) break;
        m++;
        if (m > 12) { m = 1; a++; }
    }
    return { nom: c.name, forfait: forfait, historiqueDebut: debut, mois: mois };
}


async function donneesEspace(session, { calculerSynthese, montantsClient }, moisDemande) {
    const ids = [session.client_id];
    const sit = await situationClient(session.client_id, calculerSynthese);
    const courant = sit.mois[sit.mois.length - 1];
    // le mois affiché : le mois en cours, ou un mois des archives
    const choisi = sit.mois.find(x => x.mois.slice(0, 7) === String(moisDemande || '')) || courant;
    const enCours = await db.query(
        `SELECT a.id, a.name, a.description, a.statut, a.date_livraison, a.livraison_par_client,
                a.livraison_demandee, a.livraison_demande_etat,
                a.date_debut, a.prix_vente_manuel, dv.token, dv.delai, dv.reponse_action,
                to_char(dv.updated_at AT TIME ZONE '${FUSEAU}', 'YYYY-MM-DD') AS devis_le
         FROM affaires a LEFT JOIN devis dv ON dv.affaire_id = a.id
         WHERE a.client_id = $1 AND a.statut IN ('en_cours', 'envoye')
         ORDER BY a.statut = 'envoye', a.date_livraison NULLS LAST, a.id`, ids);
    const commentaires = enCours.rows.length ? await repo.listCommentaires(
        'WHERE affaire_id = ANY($1)', [enCours.rows.map(a => a.id)]) : [];
    // montant du devis à valider (le prix fixé à la main a le dessus, comme sur la page devis)
    const aValider = enCours.rows.filter(a => a.statut === 'envoye');
    const devis = aValider.length ? await repo.listDevis('WHERE d.affaire_id = ANY($1)', [aValider.map(a => a.id)]) : [];
    const montantDevis = a => {
        if (a.prix_vente_manuel != null) return arrondi(a.prix_vente_manuel);
        const d = devis.find(x => x.affaireId === a.id);
        return d ? arrondi(montantsClient(d).totalHT) : null;
    };
    const versClient = t => ({ id: t.id, ref: t.ref, description: t.description, fin: t.fin,
        montant: t.montant, mainOeuvre: t.mainOeuvre, achats: t.achats });
    return {
        client: { nom: sit.nom },
        moi: { nom: session.nom, email: session.email },
        mois: choisi.mois,
        courant: choisi === courant,
        forfait: sit.forfait ? { montant: sit.forfait } : null,
        // jauge du mois : dépassement reporté du mois précédent + terminées du mois
        report: choisi.report,
        encours: choisi.cumul,
        depasse: choisi.depasse,
        // les mois passés depuis le début de l'historique (le plus récent d'abord)
        archives: sit.mois.slice(0, -1).reverse().map(x => ({ mois: x.mois, report: x.report, total: x.total,
            cumul: x.cumul, depasse: x.depasse, nb: x.terminees.length })),
        // en cours : jamais de prix
        enCours: enCours.rows.map(a => {
            const messages = commentaires.filter(c => c.affaireId === a.id);
            return {
                id: a.id, ref: a.name, description: a.description || '', statut: a.statut,
                livraison: a.date_livraison || null, livraisonClient: !!a.livraison_par_client,
                demande: a.livraison_demandee ? { date: a.livraison_demandee, etat: a.livraison_demande_etat } : null,
                delai: a.delai || '',
                debut: a.date_debut || null,
                devisLe: a.statut === 'envoye' ? a.devis_le : null,
                montantDevis: a.statut === 'envoye' ? montantDevis(a) : undefined,
                reponse: a.reponse_action || null,
                // la page devis existante (accepter / refuser), en attente de réponse
                lien: a.statut === 'envoye' && a.token ? '/client.html?t=' + encodeURIComponent(a.token) : null,
                // les échanges, dans les deux sens
                commentaires: messages.map(c => ({ id: c.id, auteur: c.deSomepre ? 'Somépré' : c.auteur, texte: c.texte, date: c.date,
                    deSomepre: !!c.deSomepre, mien: !c.deSomepre && c.accesId === session.id })),
                nonLus: messages.filter(c => c.deSomepre && !c.luClient).length
            };
        }),
        terminees: choisi.terminees.map(versClient)
    };
}

// Les accès vus par l'admin (sans empreintes)
async function listeAcces() {
    const { rows } = await db.query(
        `SELECT a.id, a.client_id, a.nom, a.email, a.etat, a.derniere_connexion, a.cree_le,
                a.lien_expire, a.mot_de_passe IS NOT NULL AS active, c.name AS client_nom
         FROM acces_clients a JOIN clients c ON c.id = a.client_id
         ORDER BY c.name, a.nom, a.id`);
    return rows.map(r => ({
        id: r.id, clientId: r.client_id, clientNom: r.client_nom, nom: r.nom, email: r.email,
        etat: r.etat, derniereConnexion: r.derniere_connexion, creeLe: r.cree_le,
        lienExpire: r.lien_expire && new Date(r.lien_expire) > new Date() ? r.lien_expire : null,
        motDePasse: r.active
    }));
}

// Un nouveau lien à usage unique (invitation tant que le compte n'a pas de
// mot de passe, sinon nouveau mot de passe). Remplace le précédent.
async function nouveauLien(c, accesId, invitation) {
    const j = securite.jeton();
    const duree = invitation ? DUREE_LIEN.invitation : DUREE_LIEN.mdp;
    await c.query('UPDATE acces_clients SET lien_empreinte = $2, lien_expire = $3 WHERE id = $1',
        [accesId, securite.empreinte(j), new Date(Date.now() + duree)]);
    return { jeton: j, type: invitation ? 'invitation' : 'mdp', expire: new Date(Date.now() + duree) };
}

async function accesParLien(jeton) {
    if (typeof jeton !== 'string' || jeton.length < 20) return null;
    const { rows } = await db.query(
        `SELECT a.*, c.name AS client_nom FROM acces_clients a JOIN clients c ON c.id = a.client_id
         WHERE a.lien_empreinte = $1 AND a.lien_expire > now() AND a.etat <> 'suspendu'`,
        [securite.empreinte(jeton)]);
    return rows[0] || null;
}

module.exports = function brancherEspace(app, { route, montantsClient, calculerSynthese }) {
    const calculs = { montantsClient, calculerSynthese };

    /* ═══════════════ Espace client (session client) ═══════════════ */

    const exigerClient = fn => route('Erreur de l\'espace client', async (req, res) => {
        const s = await securite.lireSession(req, res, 'client');
        if (!s) return res.status(401).json({ error: 'Connexion requise' });
        req.client = s;
        await fn(req, res);
    });

    app.post('/api/espace/connexion', route('Erreur de connexion', async (req, res) => {
        const email = String(req.body.email || '').trim().toLowerCase();
        const mdp = String(req.body.mdp || '');
        const attente = securite.bloque(req, email);
        if (attente) return res.status(429).json({ error: securite.messageBlocage(attente) });

        const { rows } = await db.query('SELECT * FROM acces_clients WHERE lower(email) = $1', [email]);
        const a = rows[0];
        if (!(await securite.verifier(mdp, a && a.mot_de_passe))) {
            securite.echec(req, email);
            return res.status(401).json({ error: 'E-mail ou mot de passe incorrect.' });
        }
        securite.reussite(req, email);
        if (a.etat === 'suspendu') {
            return res.status(403).json({ error: 'Cet accès est suspendu. Contactez Somépré.' });
        }
        await db.query('UPDATE acces_clients SET derniere_connexion = now() WHERE id = $1', [a.id]);
        await securite.ouvrirSession(req, res, 'client', a.id);
        res.json({ success: true });
    }));

    app.post('/api/espace/deconnexion', route('Erreur de déconnexion', async (req, res) => {
        await securite.fermerSession(req, res, 'client');
        res.json({ success: true });
    }));

    app.get('/api/espace/moi', exigerClient(async (req, res) => {
        res.json(await donneesEspace(req.client, calculs, req.query.mois));
    }));

    app.post('/api/espace/mot-de-passe', exigerClient(async (req, res) => {
        const actuel = String(req.body.actuel || ''), nouveau = String(req.body.nouveau || '');
        const { rows } = await db.query('SELECT mot_de_passe FROM acces_clients WHERE id = $1', [req.client.id]);
        if (!(await securite.verifier(actuel, rows[0] && rows[0].mot_de_passe))) {
            return res.status(400).json({ error: 'Le mot de passe actuel est incorrect.' });
        }
        if (nouveau.length < MDP_MIN) return res.status(400).json({ error: 'Le nouveau mot de passe doit faire au moins ' + MDP_MIN + ' caractères.' });
        if (nouveau === actuel) return res.status(400).json({ error: 'Choisissez un mot de passe différent de l\'actuel.' });
        await db.query('UPDATE acces_clients SET mot_de_passe = $2 WHERE id = $1',
            [req.client.id, await securite.chiffrer(nouveau)]);
        // les autres appareils connectés à ce compte sont déconnectés
        await db.query('DELETE FROM sessions WHERE acces_id = $1 AND empreinte <> $2', [req.client.id, req.client.empreinte]);
        res.json({ success: true });
    }));

    // Le client ajuste lui-même son forfait mensuel (tracé, visible dans Gestion)
    // Un commentaire du client sur une de ses affaires en cours (lu dans l'atelier)
    // Le client supprime un de ses propres commentaires
    app.delete('/api/espace/commentaire/:cid', exigerClient(async (req, res) => {
        if (!/^\d{1,18}$/.test(req.params.cid)) return res.status(404).json({ error: 'Commentaire introuvable' });
        const { rowCount } = await db.query(
            `DELETE FROM affaire_commentaires c USING affaires a
             WHERE c.id = $1 AND c.acces_id = $2 AND a.id = c.affaire_id AND a.client_id = $3`,
            [req.params.cid, req.client.id, req.client.client_id]);
        if (!rowCount) return res.status(404).json({ error: 'Commentaire introuvable' });
        res.json(await donneesEspace(req.client, calculs));
    }));

    app.post('/api/espace/commentaire', exigerClient(async (req, res) => {
        const texte = String(req.body.texte || '').trim();
        if (!texte) return res.status(400).json({ error: 'Écrivez votre commentaire' });
        if (texte.length > 1000) return res.status(400).json({ error: 'Commentaire trop long (1 000 caractères au plus)' });
        const auteur = req.client.nom || req.client.email;
        const { rows } = await db.query(
            `INSERT INTO affaire_commentaires (affaire_id, acces_id, auteur, texte)
             SELECT a.id, $3, $4, $5 FROM affaires a
             WHERE a.id = $1 AND a.client_id = $2 AND a.statut IN ('en_cours', 'envoye')
             RETURNING id, affaire_id`,
            [String(req.body.affaireId || ''), req.client.client_id, req.client.id, auteur, texte]);
        if (!rows[0]) return res.status(404).json({ error: 'Affaire introuvable' });
        // signalé à l'atelier (cloche, alerte)
        await db.query(
            `INSERT INTO notifications (type, affaire_id, commentaire_id, auteur, texte) VALUES ('commentaire', $1, $2, $3, $4)`,
            [rows[0].affaire_id, rows[0].id, auteur, texte.slice(0, 300)]);
        res.json(await donneesEspace(req.client, calculs));
    }));

    // Une affaire en cours sans date de livraison : le client indique la sienne
    // (seulement la sienne, en cours, sans date ; Somépré peut la changer ensuite)
    // Demande de date de livraison : le client propose, Somépré confirme,
    // refuse ou contre-propose (une demande en cours par affaire)
    app.put('/api/espace/livraison', exigerClient(async (req, res) => {
        const date = String(req.body.date || '');
        if (!dateIso(date)) return res.status(400).json({ error: 'Date invalide' });
        const { rows: [auj] } = await db.query(`SELECT to_char(now() AT TIME ZONE '${FUSEAU}', 'YYYY-MM-DD') AS d`);
        if (date < auj.d) return res.status(400).json({ error: 'Choisissez une date à venir' });
        const { rowCount } = await db.query(
            `UPDATE affaires SET livraison_demandee = $3, livraison_demande_etat = 'attente', livraison_demande_le = now()
             WHERE id = $1 AND client_id = $2 AND statut = 'en_cours'`,
            [String(req.body.affaireId || ''), req.client.client_id, date]);
        if (!rowCount) return res.status(404).json({ error: 'Affaire introuvable' });
        // signalé à l'atelier : une demande de date attend sa réponse
        await db.query(
            `INSERT INTO notifications (type, affaire_id, auteur, texte) VALUES ('livraison', $1, $2, $3)`,
            [String(req.body.affaireId), req.client.nom || req.client.email, date]);
        res.json({ success: true });
    }));

    // Le client a lu les messages de Somépré sur une de ses affaires
    app.post('/api/espace/messages/lu', exigerClient(async (req, res) => {
        await db.query(
            `UPDATE affaire_commentaires c SET lu_client = TRUE FROM affaires a
             WHERE a.id = c.affaire_id AND a.id = $1 AND a.client_id = $2 AND c.de_somepre AND NOT c.lu_client`,
            [String(req.body.affaireId || ''), req.client.client_id]);
        res.json({ success: true });
    }));

    // Lien d'invitation ou de nouveau mot de passe : à qui il appartient
    app.post('/api/espace/lien', route('Erreur de lecture', async (req, res) => {
        const a = await accesParLien(req.body.jeton);
        if (!a) return res.status(404).json({ error: 'Ce lien n\'est plus valable. Demandez-en un nouveau à Somépré.' });
        res.json({ nom: a.nom, email: a.email, client: a.client_nom, invitation: !a.mot_de_passe });
    }));

    // Le client choisit son mot de passe : le lien est consommé, il est connecté
    app.post('/api/espace/lien/valider', route('Erreur d\'enregistrement', async (req, res) => {
        const a = await accesParLien(req.body.jeton);
        if (!a) return res.status(404).json({ error: 'Ce lien n\'est plus valable. Demandez-en un nouveau à Somépré.' });
        const mdp = String(req.body.mdp || '');
        if (mdp.length < MDP_MIN) return res.status(400).json({ error: 'Le mot de passe doit faire au moins ' + MDP_MIN + ' caractères.' });
        await db.query(
            `UPDATE acces_clients SET mot_de_passe = $2, etat = 'actif', lien_empreinte = NULL, lien_expire = NULL,
                                      derniere_connexion = now() WHERE id = $1`,
            [a.id, await securite.chiffrer(mdp)]);
        await db.query('DELETE FROM sessions WHERE acces_id = $1', [a.id]);
        await securite.ouvrirSession(req, res, 'client', a.id);
        res.json({ success: true });
    }));

    /* ═══════════════ Gestion › Accès clients (admin atelier) ═══════════════ */
    // La session atelier est vérifiée par exigerAtelier ; le droit admin est
    // revérifié ici, route par route (ne dépend pas d'une comparaison de chemin).
    const exigerAdmin = (req, res, next) => (req.moi && req.moi.admin)
        ? next() : res.status(403).json({ error: 'Réservé aux administrateurs' });

    app.get('/api/acces-clients', exigerAdmin, route('Erreur de lecture', async (req, res) => {
        const acces = await listeAcces();
        const ids = Array.from(new Set(acces.map(a => a.clientId)));
        const [situations, { rows: clients }, debut] = await Promise.all([
            Promise.all(ids.map(id => situationClient(id, calculerSynthese))),
            db.query('SELECT id, forfait_mensuel, forfait_modifie_le, forfait_modifie_par, historique_debut FROM clients WHERE id = ANY($1)', [ids]),
            debutDuMois()
        ]);
        const forfaits = {};
        clients.forEach(c => {
            const sit = situations[ids.indexOf(c.id)], cour = sit.mois[sit.mois.length - 1];
            forfaits[c.id] = {
                montant: c.forfait_mensuel > 0 ? arrondi(c.forfait_mensuel) : null,
                modifieLe: c.forfait_modifie_le, modifiePar: c.forfait_modifie_par || '',
                // le mois en cours : dépassement reporté + terminées du mois
                encours: cour.cumul, report: cour.report,
                historiqueDebut: c.historique_debut || null
            };
        });
        res.json({ acces, forfaits, mois: debut });
    }));

    app.post('/api/acces-clients', exigerAdmin, route('Erreur de création', async (req, res) => {
        const email = String(req.body.email || '').trim();
        const nom = String(req.body.nom || '').trim().slice(0, 120);
        if (!emailValide(email)) return res.status(400).json({ error: 'Adresse e-mail invalide' });
        if (!nom) return res.status(400).json({ error: 'Indiquez le nom de la personne' });
        const resultat = await db.tx(async (c) => {
            const { rows: existant } = await c.query('SELECT 1 FROM acces_clients WHERE lower(email) = lower($1)', [email]);
            if (existant[0]) return null;
            const { rows } = await c.query(
                'INSERT INTO acces_clients (client_id, nom, email) VALUES ($1, $2, $3) RETURNING id',
                [req.body.clientId, nom, email]);
            return { id: rows[0].id, lien: await nouveauLien(c, rows[0].id, true) };
        });
        if (!resultat) return res.status(409).json({ error: 'Cette adresse a déjà un accès' });
        const acces = (await listeAcces()).find(a => a.id === resultat.id);
        res.json({ acces, lien: resultat.lien });
    }));

    app.put('/api/acces-clients/:id', exigerAdmin, route('Erreur de mise à jour', async (req, res) => {
        const b = req.body;
        const { rows } = await db.query('SELECT * FROM acces_clients WHERE id = $1', [req.params.id]);
        const a = rows[0];
        if (!a) return res.status(404).json({ error: 'Accès introuvable' });
        const email = b.email === undefined ? a.email : String(b.email).trim();
        const nom = b.nom === undefined ? a.nom : String(b.nom).trim().slice(0, 120);
        if (!emailValide(email)) return res.status(400).json({ error: 'Adresse e-mail invalide' });
        if (!nom) return res.status(400).json({ error: 'Indiquez le nom de la personne' });
        let etat = a.etat;
        if (b.suspendu === true) etat = 'suspendu';
        if (b.suspendu === false) etat = a.mot_de_passe ? 'actif' : 'invite';
        const { rows: autre } = await db.query(
            'SELECT 1 FROM acces_clients WHERE lower(email) = lower($1) AND id <> $2', [email, a.id]);
        if (autre[0]) return res.status(409).json({ error: 'Cette adresse a déjà un accès' });
        await db.query('UPDATE acces_clients SET nom = $2, email = $3, etat = $4 WHERE id = $1', [a.id, nom, email, etat]);
        // un accès suspendu est déconnecté partout, tout de suite
        if (etat === 'suspendu') await db.query('DELETE FROM sessions WHERE acces_id = $1', [a.id]);
        res.json({ acces: (await listeAcces()).find(x => x.id === a.id) });
    }));

    app.post('/api/acces-clients/:id/lien', exigerAdmin, route('Erreur de création du lien', async (req, res) => {
        const { rows } = await db.query('SELECT id, mot_de_passe, etat FROM acces_clients WHERE id = $1', [req.params.id]);
        const a = rows[0];
        if (!a) return res.status(404).json({ error: 'Accès introuvable' });
        if (a.etat === 'suspendu') return res.status(409).json({ error: 'Réactivez d\'abord cet accès' });
        res.json({ lien: await nouveauLien(db, a.id, !a.mot_de_passe) });
    }));

    app.delete('/api/acces-clients/:id', exigerAdmin, route('Erreur de suppression', async (req, res) => {
        await db.query('DELETE FROM acces_clients WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    }));

    // Début de l'historique d'un client (archives et reports de son espace) ; vide = le mois en cours
    app.put('/api/clients/:id/historique', exigerAdmin, route('Erreur de mise à jour', async (req, res) => {
        const date = req.body.date ? String(req.body.date) : null;
        if (date !== null && !dateIso(date)) return res.status(400).json({ error: 'Date invalide' });
        const { rowCount } = await db.query('UPDATE clients SET historique_debut = $2 WHERE id = $1', [req.params.id, date]);
        if (!rowCount) return res.status(404).json({ error: 'Client non trouvé' });
        res.json({ success: true });
    }));

    // Forfait mensuel d'un client, réglé par Somépré (vide ou 0 = pas de forfait)
    app.put('/api/clients/:id/forfait', exigerAdmin, route('Erreur de mise à jour', async (req, res) => {
        const brut = req.body.montant;
        const montant = brut === null || brut === '' || brut === undefined ? null : arrondi(brut);
        if (montant !== null && (montant < 0 || montant > MAX_FORFAIT)) return res.status(400).json({ error: 'Montant invalide' });
        const { rowCount } = await db.query(
            `UPDATE clients SET forfait_mensuel = $2, forfait_modifie_le = now(), forfait_modifie_par = 'Somépré' WHERE id = $1`,
            [req.params.id, montant > 0 ? montant : null]);
        if (!rowCount) return res.status(404).json({ error: 'Client non trouvé' });
        res.json({ success: true });
    }));

    /* ═══════════════ Échanges et délais, côté atelier (admin) ═══════════════ */

    // Message de Somépré au client, sur une affaire (le client le voit dans son espace)
    async function messageSomepre(c, affaireId, auteur, texte) {
        await c.query(
            `INSERT INTO affaire_commentaires (affaire_id, auteur, texte, de_somepre, lu, lu_client)
             VALUES ($1, $2, $3, TRUE, TRUE, FALSE)`, [affaireId, auteur, texte]);
    }
    const dateFr = iso => String(iso).slice(0, 10).split('-').reverse().join('/');

    app.post('/api/affaires/:id/messages', exigerAdmin, route('Erreur d\'envoi', async (req, res) => {
        const texte = String(req.body.texte || '').trim();
        if (!texte) return res.status(400).json({ error: 'Écrivez votre message' });
        if (texte.length > 1000) return res.status(400).json({ error: 'Message trop long (1 000 caractères au plus)' });
        const { rows } = await db.query('SELECT id FROM affaires WHERE id = $1', [req.params.id]);
        if (!rows[0]) return res.status(404).json({ error: 'Affaire introuvable' });
        await messageSomepre(db, req.params.id, req.moi.name, texte);
        // répondre, c'est avoir lu ce que le client a écrit
        await db.query('UPDATE affaire_commentaires SET lu = TRUE WHERE affaire_id = $1 AND NOT lu', [req.params.id]);
        await db.query(`UPDATE notifications SET lu = TRUE WHERE affaire_id = $1 AND type = 'commentaire' AND NOT lu`, [req.params.id]);
        res.json({ commentaires: await repo.listCommentaires('WHERE affaire_id = $1', [req.params.id]) });
    }));

    // Réponse à la demande de date du client : confirmer, refuser, contre-proposer
    app.post('/api/affaires/:id/livraison-reponse', exigerAdmin, route('Erreur d\'enregistrement', async (req, res) => {
        const decision = req.body.decision;
        if (!['confirmer', 'refuser', 'contre'].includes(decision)) return res.status(400).json({ error: 'Réponse inconnue' });
        const contre = String(req.body.date || '');
        if (decision === 'contre' && !dateIso(contre)) return res.status(400).json({ error: 'Indiquez la date proposée' });
        const resultat = await db.tx(async (c) => {
            const { rows } = await c.query(
                `SELECT id, livraison_demandee, livraison_demande_etat, date_livraison FROM affaires WHERE id = $1 FOR UPDATE`, [req.params.id]);
            const a = rows[0];
            if (!a) return { code: 404, error: 'Affaire introuvable' };
            if (a.livraison_demande_etat !== 'attente' || !a.livraison_demandee) return { code: 409, error: 'Aucune demande en attente' };
            let message;
            if (decision === 'confirmer') {
                await c.query(`UPDATE affaires SET date_livraison = livraison_demandee, livraison_par_client = TRUE,
                               livraison_demande_etat = 'confirmee' WHERE id = $1`, [a.id]);
                message = 'Livraison confirmée pour le ' + dateFr(a.livraison_demandee) + '.';
            } else if (decision === 'refuser') {
                await c.query(`UPDATE affaires SET livraison_demande_etat = 'refusee' WHERE id = $1`, [a.id]);
                message = 'Nous ne pouvons pas livrer le ' + dateFr(a.livraison_demandee) + '. '
                    + (a.date_livraison ? 'La livraison reste prévue le ' + dateFr(a.date_livraison) + '.' : 'Nous revenons vers vous avec une date.');
            } else {
                await c.query(`UPDATE affaires SET date_livraison = $2, livraison_par_client = FALSE,
                               livraison_demande_etat = 'contre' WHERE id = $1`, [a.id, contre]);
                message = 'Le ' + dateFr(a.livraison_demandee) + ' n\'est pas possible : nous vous proposons une livraison le ' + dateFr(contre) + '.';
            }
            const motif = String(req.body.message || '').trim().slice(0, 500);
            await messageSomepre(c, a.id, req.moi.name, message + (motif ? '\n' + motif : ''));
            await c.query(`UPDATE notifications SET lu = TRUE WHERE affaire_id = $1 AND type = 'livraison' AND NOT lu`, [a.id]);
            return null;
        });
        if (resultat) return res.status(resultat.code).json({ error: resultat.error });
        res.json({ affaire: await repo.getAffaire(req.params.id) });
    }));
};
