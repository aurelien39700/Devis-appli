// Sécurité : mots de passe chiffrés, sessions par cookie, limitation des essais.
//
// - Un mot de passe n'est jamais renvoyé par l'API ni comparé dans le
//   navigateur : le serveur le vérifie et ouvre une session.
// - La session tient dans un cookie HttpOnly (illisible par le JavaScript de
//   la page) ; la base n'en garde que l'empreinte SHA-256.
// - Deux sessions distinctes : l'atelier (comptes users) et l'espace client
//   (table acces_clients). Un client connecté n'a donc aucun accès à l'API
//   de l'atelier.
const crypto = require('crypto');
const db = require('../db');

/* ═══════════════ Mots de passe ═══════════════ */

// Format gardé en base : scrypt$<sel hex>$<empreinte hex>. Les mots de passe
// enregistrés en clair avant cette version restent acceptés une fois, puis
// sont réécrits chiffrés à la connexion (voir aChiffrer).
const PREFIXE = 'scrypt$';
const scrypt = (mdp, sel) => new Promise((ok, ko) =>
    crypto.scrypt(String(mdp), sel, 64, (err, cle) => (err ? ko(err) : ok(cle))));

async function chiffrer(mdp) {
    const sel = crypto.randomBytes(16);
    return PREFIXE + sel.toString('hex') + '$' + (await scrypt(mdp, sel)).toString('hex');
}

const aChiffrer = stocke => typeof stocke === 'string' && !stocke.startsWith(PREFIXE);

// Empreinte factice : quand le compte n'existe pas, on calcule quand même un
// scrypt pour que la réponse prenne le même temps (on ne devine pas les comptes).
let factice = null;

async function verifier(mdp, stocke) {
    if (typeof mdp !== 'string' || !mdp) return false;
    if (!stocke) {
        factice = factice || await chiffrer(crypto.randomBytes(12).toString('hex'));
        await verifier(mdp, factice);
        return false;
    }
    if (aChiffrer(stocke)) {
        const a = Buffer.from(mdp), b = Buffer.from(stocke);
        return a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    const [, selHex, cleHex] = stocke.split('$');
    const attendu = Buffer.from(cleHex || '', 'hex');
    const cle = await scrypt(mdp, Buffer.from(selHex || '', 'hex'));
    return attendu.length === cle.length && crypto.timingSafeEqual(cle, attendu);
}

/* ═══════════════ Jetons et sessions ═══════════════ */

const jeton = () => crypto.randomBytes(32).toString('base64url');
const empreinte = j => crypto.createHash('sha256').update(String(j)).digest('hex');

const JOUR = 864e5;
// L'atelier reste connecté longtemps (tablettes de l'atelier) ; une session
// utilisée est prolongée d'elle-même.
const DUREE = { atelier: 90 * JOUR, client: 30 * JOUR };
const COOKIE = { atelier: 'somepre_atelier', client: 'somepre_espace' };

function lireCookie(req, nom) {
    for (const morceau of String(req.headers.cookie || '').split(';')) {
        const i = morceau.indexOf('=');
        if (i > 0 && morceau.slice(0, i).trim() === nom) {
            try { return decodeURIComponent(morceau.slice(i + 1).trim()); } catch (e) { return null; }
        }
    }
    return null;
}

function ecrireCookie(req, res, nom, valeur, dureeMs) {
    const attributs = [nom + '=' + encodeURIComponent(valeur), 'Path=/', 'HttpOnly', 'SameSite=Lax',
        'Max-Age=' + Math.max(0, Math.floor(dureeMs / 1000))];
    // en HTTPS (Render) le cookie ne circule jamais en clair
    if (req.secure) attributs.push('Secure');
    res.append('Set-Cookie', attributs.join('; '));
}

async function ouvrirSession(req, res, type, id) {
    const j = jeton();
    await db.query(
        'INSERT INTO sessions (empreinte, user_id, acces_id, expire_le) VALUES ($1, $2, $3, $4)',
        [empreinte(j), type === 'atelier' ? id : null, type === 'client' ? id : null,
         new Date(Date.now() + DUREE[type])]);
    ecrireCookie(req, res, COOKIE[type], j, DUREE[type]);
    // ménage des sessions expirées, au passage
    db.query('DELETE FROM sessions WHERE expire_le < now()').catch(() => {});
}

// La session du cookie (ou null) ; prolongée quand elle a passé la moitié de sa durée.
async function lireSession(req, res, type) {
    const j = lireCookie(req, COOKIE[type]);
    if (!j) return null;
    const e = empreinte(j);
    const { rows } = await db.query(type === 'atelier'
        ? `SELECT s.expire_le, u.id, u.name, u.is_admin
           FROM sessions s JOIN users u ON u.id = s.user_id
           WHERE s.empreinte = $1 AND s.expire_le > now()`
        : `SELECT s.expire_le, a.id, a.client_id, a.nom, a.email, a.etat
           FROM sessions s JOIN acces_clients a ON a.id = s.acces_id
           WHERE s.empreinte = $1 AND s.expire_le > now()`, [e]);
    const s = rows[0];
    if (!s || (type === 'client' && s.etat !== 'actif')) return null;
    if (new Date(s.expire_le).getTime() - Date.now() < DUREE[type] / 2) {
        await db.query('UPDATE sessions SET expire_le = $2 WHERE empreinte = $1',
            [e, new Date(Date.now() + DUREE[type])]);
        ecrireCookie(req, res, COOKIE[type], j, DUREE[type]);
    }
    s.empreinte = e;
    return s;
}

async function fermerSession(req, res, type) {
    const j = lireCookie(req, COOKIE[type]);
    if (j) await db.query('DELETE FROM sessions WHERE empreinte = $1', [empreinte(j)]);
    ecrireCookie(req, res, COOKIE[type], '', 0);
}

// Qui est connecté à l'atelier, tel que le front l'attend. Le compte « Admin »
// signe « Administrateur », comme avant.
function identiteAtelier(s) {
    const admin = s.name === 'Admin' || !!s.is_admin;
    return s.name === 'Admin'
        ? { type: 'admin', name: 'Administrateur', admin: true, id: s.id, compteAdmin: true }
        : { type: admin ? 'admin' : 'user', name: s.name, userId: s.id, admin, id: s.id };
}

/* ═══════════════ Limitation des essais ═══════════════ */

// Après 8 échecs pour un même compte depuis une même adresse (ou 30 échecs
// d'une même adresse, tous comptes confondus), la connexion est bloquée
// 15 minutes.
const essais = new Map();
const FENETRE = 15 * 60e3;
const LIMITES = { compte: 8, adresse: 30 };

function cles(req, compte) {
    return [['compte', req.ip + '|' + String(compte || '').toLowerCase()], ['adresse', req.ip]];
}
// Minutes d'attente restantes (0 = libre)
function bloque(req, compte) {
    let attente = 0;
    for (const [type, cle] of cles(req, compte)) {
        const e = essais.get(type + ':' + cle);
        if (!e) continue;
        if (Date.now() > e.jusqua) { essais.delete(type + ':' + cle); continue; }
        if (e.n >= LIMITES[type]) attente = Math.max(attente, Math.ceil((e.jusqua - Date.now()) / 60e3));
    }
    return attente;
}
function echec(req, compte) {
    for (const [type, cle] of cles(req, compte)) {
        const k = type + ':' + cle, e = essais.get(k);
        if (!e || Date.now() > e.jusqua) essais.set(k, { n: 1, jusqua: Date.now() + FENETRE });
        else e.n++;
    }
    if (essais.size > 5000) {
        for (const [k, e] of essais) if (Date.now() > e.jusqua) essais.delete(k);
    }
}
function reussite(req, compte) {
    essais.delete('compte:' + cles(req, compte)[0][1]);
}
const messageBlocage = min => 'Trop d\'essais. Réessayez dans ' + min + ' minute' + (min > 1 ? 's' : '') + '.';

/* ═══════════════ Contrôle d'accès à l'API de l'atelier ═══════════════ */

// Routes de /api ouvertes sans session atelier : la connexion elle-même, la
// page devis publique (lien par jeton) et l'espace client (sa propre session).
const LIBRES = [/^\/connexion$/, /^\/deconnexion$/, /^\/moi$/, /^\/atelier\/noms$/, /^\/public\//, /^\/espace\//];

// Ce qu'un compte atelier sans droits admin peut modifier : ses propres
// saisies (vérifié route par route), et la création d'une affaire ou du poste
// Soudure depuis la fenêtre de pointage.
const permisUtilisateur = req => /^\/entries(\/\d+)?$/.test(req.path)
    || (req.method === 'POST' && (req.path === '/affaires' || req.path === '/postes'));
// Lecture réservée aux admins : les comptes de l'espace client
const lectureAdmin = req => /^\/acces-clients/i.test(req.path);

function exigerAtelier() {
    return async (req, res, next) => {
        if (LIBRES.some(r => r.test(req.path))) return next();
        try {
            const s = await lireSession(req, res, 'atelier');
            if (!s) return res.status(401).json({ error: 'Connexion requise' });
            req.moi = identiteAtelier(s);
            const lecture = req.method === 'GET' || req.method === 'HEAD';
            if (!req.moi.admin && ((lecture && lectureAdmin(req)) || (!lecture && !permisUtilisateur(req)))) {
                return res.status(403).json({ error: 'Réservé aux administrateurs' });
            }
            next();
        } catch (err) {
            console.error('❌ Session :', err.message);
            res.status(500).json({ error: 'Erreur de session' });
        }
    };
}

module.exports = {
    chiffrer, verifier, aChiffrer, jeton, empreinte,
    ouvrirSession, lireSession, fermerSession, identiteAtelier,
    bloque, echec, reussite, messageBlocage, exigerAtelier
};
