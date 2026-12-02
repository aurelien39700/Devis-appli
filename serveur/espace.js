// Espace client : un client suit ses affaires et l'encours de son forfait de
// maintenance, sans jamais voir le détail du pointage (heures, postes,
// personnes). Plus, côté atelier (admin), la gestion de ces accès.
//
// Encours du mois = la main-d'œuvre pointée ce mois-ci (heure de Paris) sur
// ses affaires en régie (la maintenance), valorisée par le même calcul que la
// synthèse de la fiche affaire (calculerSynthese) : heures x taux (celui du
// devis pour un poste chiffré, sinon celui du poste) x coefficient. Comme
// dans l'atelier, une affaire est en régie sans devis ou avec un devis vide
// (aucune heure budgétée, aucun achat). Les achats réels n'ont pas de date :
// ils n'entrent pas dans le mois.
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

// Début du mois en cours (heure de Paris), au format AAAA-MM-01
async function debutDuMois() {
    const { rows } = await db.query(
        `SELECT to_char(date_trunc('month', now() AT TIME ZONE '${FUSEAU}'), 'YYYY-MM-DD') AS d`);
    return rows[0].d;
}

// Les affaires visibles des clients donnés, avec la valeur du mois en cours.
// Jamais les saisies elles-mêmes : seulement un montant par affaire.
async function affairesDesClients(clientIds, calculerSynthese) {
    const affaires = await repo.listAffaires(
        `WHERE client_id = ANY($1) AND statut NOT IN ('brouillon', 'archivee')`, [clientIds]);
    if (!affaires.length) return [];
    const ids = affaires.map(a => a.id);
    const [devis, entries, postes] = await Promise.all([
        repo.listDevis('WHERE d.affaire_id = ANY($1)', [ids]),
        repo.listEntries(`WHERE e.affaire_id = ANY($1)
            AND (e.date AT TIME ZONE '${FUSEAU}') >= date_trunc('month', now() AT TIME ZONE '${FUSEAU}')`, [ids]),
        repo.listPostes()
    ]);
    return affaires.map(a => {
        const d = devis.find(x => x.affaireId === a.id) || null;
        const s = calculerSynthese({ affaires: [a], devis: d ? [d] : [], postes, achatsReels: [],
            entries: entries.filter(e => e.affaireId === a.id) }, a.id);
        const devisVide = !d || (s.totaux.budgetHeures === 0 && s.totaux.budgetAchats === 0);
        return {
            id: a.id, clientId: a.clientId, nom: a.name, description: a.description || '',
            statut: a.statut, livraison: a.dateLivraison || null, devis: d,
            // un devis envoyé attend la réponse du client, même vide
            surDevis: a.statut === 'envoye' ? !!d : !devisVide,
            montantMois: arrondi(s.totaux.reelMontant * s.coeffMarge)
        };
    }).sort((x, y) => String(x.livraison || '9999').localeCompare(String(y.livraison || '9999')) || Number(x.id) - Number(y.id));
}

// Maintenance du mois : les affaires en régie en cours, et celles pointées
// ce mois-ci (même terminées) ; leur somme fait l'encours de la jauge.
const deMaintenance = a => !a.surDevis && (a.statut === 'en_cours' || a.montantMois > 0);
const encoursDe = affaires => arrondi(affaires.filter(deMaintenance).reduce((s, a) => s + a.montantMois, 0));

async function donneesEspace(session, { montantsClient, calculerSynthese }) {
    const [{ rows: [client] }, affaires, debut] = await Promise.all([
        db.query('SELECT name, forfait_mensuel, forfait_modifie_le, forfait_modifie_par FROM clients WHERE id = $1',
            [session.client_id]),
        affairesDesClients([session.client_id], calculerSynthese),
        debutDuMois()
    ]);
    const ordre = { en_cours: 0, envoye: 1, terminee: 2 };
    const tri = (x, y) => ordre[x.statut] - ordre[y.statut];
    const maintenance = affaires.filter(deMaintenance).sort(tri);
    const surDevis = affaires.filter(a => a.surDevis && (a.statut === 'envoye' || a.statut === 'en_cours')).sort(tri);
    return {
        client: { nom: client ? client.name : '' },
        moi: { nom: session.nom, email: session.email },
        mois: debut,
        forfait: client && client.forfait_mensuel > 0 ? {
            montant: arrondi(client.forfait_mensuel),
            modifieLe: client.forfait_modifie_le,
            modifiePar: client.forfait_modifie_par || ''
        } : null,
        encours: encoursDe(affaires),
        maintenance: maintenance.map(a => ({
            ref: a.nom, description: a.description, statut: a.statut, livraison: a.livraison, montant: a.montantMois
        })),
        devis: surDevis.map(a => ({
            ref: a.nom, description: a.description, statut: a.statut, livraison: a.livraison,
            delai: a.devis.delai || '',
            montant: arrondi(montantsClient(a.devis).totalHT),
            reponse: a.devis.reponseClient ? a.devis.reponseClient.action : null,
            // la page devis existante (accepter / refuser), seulement en attente de réponse
            lien: a.statut === 'envoye' && a.devis.token ? '/client.html?t=' + encodeURIComponent(a.devis.token) : null
        }))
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
        res.json(await donneesEspace(req.client, calculs));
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
    app.put('/api/espace/forfait', exigerClient(async (req, res) => {
        const montant = arrondi(req.body.montant);
        if (!(montant > 0) || montant > MAX_FORFAIT) return res.status(400).json({ error: 'Indiquez un montant valide.' });
        await db.query(
            `UPDATE clients SET forfait_mensuel = $2, forfait_modifie_le = now(), forfait_modifie_par = $3 WHERE id = $1`,
            [req.client.client_id, montant, req.client.nom || req.client.email]);
        res.json(await donneesEspace(req.client, calculs));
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
    // Le contrôle de session et du droit admin est fait par exigerAtelier.

    app.get('/api/acces-clients', route('Erreur de lecture', async (req, res) => {
        const acces = await listeAcces();
        const ids = Array.from(new Set(acces.map(a => a.clientId)));
        const [affaires, { rows: clients }, debut] = await Promise.all([
            ids.length ? affairesDesClients(ids, calculerSynthese) : [],
            db.query('SELECT id, forfait_mensuel, forfait_modifie_le, forfait_modifie_par FROM clients WHERE id = ANY($1)', [ids]),
            debutDuMois()
        ]);
        const forfaits = {};
        clients.forEach(c => {
            forfaits[c.id] = {
                montant: c.forfait_mensuel > 0 ? arrondi(c.forfait_mensuel) : null,
                modifieLe: c.forfait_modifie_le, modifiePar: c.forfait_modifie_par || '',
                encours: encoursDe(affaires.filter(a => a.clientId === c.id))
            };
        });
        res.json({ acces, forfaits, mois: debut });
    }));

    app.post('/api/acces-clients', route('Erreur de création', async (req, res) => {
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

    app.put('/api/acces-clients/:id', route('Erreur de mise à jour', async (req, res) => {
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

    app.post('/api/acces-clients/:id/lien', route('Erreur de création du lien', async (req, res) => {
        const { rows } = await db.query('SELECT id, mot_de_passe, etat FROM acces_clients WHERE id = $1', [req.params.id]);
        const a = rows[0];
        if (!a) return res.status(404).json({ error: 'Accès introuvable' });
        if (a.etat === 'suspendu') return res.status(409).json({ error: 'Réactivez d\'abord cet accès' });
        res.json({ lien: await nouveauLien(db, a.id, !a.mot_de_passe) });
    }));

    app.delete('/api/acces-clients/:id', route('Erreur de suppression', async (req, res) => {
        await db.query('DELETE FROM acces_clients WHERE id = $1', [req.params.id]);
        res.json({ success: true });
    }));

    // Forfait mensuel d'un client, réglé par Somépré (vide ou 0 = pas de forfait)
    app.put('/api/clients/:id/forfait', route('Erreur de mise à jour', async (req, res) => {
        const brut = req.body.montant;
        const montant = brut === null || brut === '' || brut === undefined ? null : arrondi(brut);
        if (montant !== null && (montant < 0 || montant > MAX_FORFAIT)) return res.status(400).json({ error: 'Montant invalide' });
        const { rowCount } = await db.query(
            `UPDATE clients SET forfait_mensuel = $2, forfait_modifie_le = now(), forfait_modifie_par = 'Somépré' WHERE id = $1`,
            [req.params.id, montant > 0 ? montant : null]);
        if (!rowCount) return res.status(404).json({ error: 'Client non trouvé' });
        res.json({ success: true });
    }));
};
