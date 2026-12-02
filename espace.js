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

    /* ═══════════════ l'espace ═══════════════ */
    const STATUT = { en_cours: ['p-cours', 'En cours'], terminee: ['p-fini', 'Terminée'], envoye: ['p-devis', 'Devis à valider'] };
    function statutHTML(x) {
        if (x.statut === 'envoye') {
            if (x.reponse === 'refuse') return '<span class="pill p-fini">Devis refusé</span>';
            if (x.lien) return '<a class="pill p-devis" href="' + esc(x.lien) + '" target="_blank" rel="noopener">Devis à valider ›</a>';
        }
        const s = STATUT[x.statut] || ['p-fini', x.statut];
        return '<span class="pill ' + s[0] + '">' + s[1] + '</span>';
    }
    // En cours : livraison estimée, jamais de prix. Sans date, le client indique la sienne.
    const aujourdhuiIso = () => {
        const d = new Date();
        return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    };
    function livraisonHTML(x) {
        if (x.statut === 'envoye') return x.delai ? 'Délai ' + esc(x.delai) : '—';
        if (x.livraison) {
            return '<span class="m">Livraison estimée </span>' + dateFr(x.livraison)
                + (x.livraisonClient ? '<small class="votre">votre date</small>' : '');
        }
        return '<button type="button" class="lien-date" data-date="' + esc(x.id) + '">Indiquer une date</button>'
            + '<form class="saisie-date" data-date-form="' + esc(x.id) + '" hidden>'
            + '<input class="in" type="date" min="' + aujourdhuiIso() + '" aria-label="Date de livraison souhaitée pour ' + esc(x.ref) + '">'
            + '<button type="submit" class="btn btn-arc btn-sm">OK</button></form>';
    }
    const nomAffaire = x => '<span class="ref">' + esc(x.ref) + '</span>'
        + (x.description ? '<span class="desc">' + esc(x.description) + '</span>' : '');
    // Une affaire en cours : nom, statut, livraison estimée, puis ses commentaires
    const quand = iso => new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const affaireEnCours = x => '<li class="aff">'
        + '<div class="aff-haut"><div class="aff-nom">' + nomAffaire(x) + '</div>'
        + '<div class="aff-statut">' + statutHTML(x) + '</div>'
        + '<div class="aff-liv"><span class="aff-lab">Livraison estimée</span>' + livraisonHTML(x) + '</div></div>'
        + (x.commentaires.length ? '<ul class="coms">' + x.commentaires.map(c => '<li><span class="com-t">' + esc(c.auteur)
            + ' · ' + quand(c.date) + '</span><p>' + esc(c.texte) + '</p></li>').join('') + '</ul>' : '')
        + '<button type="button" class="lien-com" data-com="' + esc(x.id) + '">Laisser un commentaire</button>'
        + '<form class="saisie-com" data-com-form="' + esc(x.id) + '" hidden>'
        + '<textarea class="in" rows="3" maxlength="1000" aria-label="Commentaire sur ' + esc(x.ref)
        + '" placeholder="Une précision, une question, une urgence : Somépré le lira sur l’affaire."></textarea>'
        + '<div><button type="button" class="btn btn-sm" data-com-annule>Annuler</button>'
        + '<button type="submit" class="btn btn-arc btn-sm">Envoyer</button></div></form>'
        + '</li>';
    const ligneTerminee = x => '<tr><td>' + nomAffaire(x) + '</td>'
        + '<td class="liv"><span class="m">Terminée le </span>' + dateFr(x.fin) + '</td>'
        + '<td class="num">' + eur(x.montant) + '</td></tr>';

    function jaugeHTML(d) {
        const debut = versDate(d.mois);
        const nomMois = debut.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
        const suivant = new Date(debut.getFullYear(), debut.getMonth() + 1, 1).toLocaleDateString('fr-FR', { month: 'long' });
        const situation = 'Situation au ' + new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
        const f = d.forfait;
        if (!f) {
            return '<div class="j"><div class="j-l1"><span class="j-titre">Terminé en ' + nomMois + '</span></div>'
                + '<div class="j-l2"><b class="j-val">' + eur(d.encours) + '</b><span class="j-sur">HT</span></div>'
                + '<div class="j-l3"><span>' + situation + '</span></div></div>';
        }
        const p = d.encours / f.montant, w = Math.min(100, p * 100).toFixed(1);
        return '<div class="j' + (p > 1 ? ' over' : p >= 0.9 ? ' haut' : '') + '">'
            + '<div class="j-l1"><span class="j-titre">Maintenance · ' + nomMois + '</span>'
            + '<span class="j-forfait">Forfait ' + eur(f.montant) + ' HT / mois<button type="button" id="btnAjuster">Ajuster</button></span></div>'
            + '<div class="j-l2"><b class="j-val">' + eur(d.encours) + '</b><span class="j-sur">HT sur ' + eur(f.montant) + '</span>'
            + '<span class="j-reste">' + (p > 1 ? 'Dépassement ' + eur(d.encours - f.montant) : 'Reste ' + eur(f.montant - d.encours)) + '</span></div>'
            + '<div class="j-barre" role="meter" aria-label="Part du forfait utilisée" aria-valuemin="0" aria-valuemax="' + f.montant
            + '" aria-valuenow="' + d.encours + '"><i data-w="' + w + '"></i></div>'
            + '<div class="j-l3"><span><b>' + Math.round(p * 100) + ' %</b> du forfait</span><span>' + situation
            + ' · repart à zéro le 1<sup>er</sup> ' + suivant + '</span></div></div>';
    }

    function rendreEspace(d) {
        $('#ecAv').textContent = initiales(d.moi.nom || d.moi.email);
        $('#ecNom').textContent = d.moi.nom || d.moi.email;
        $('#ecClient').textContent = d.client.nom;
        const mois = versDate(d.mois).toLocaleDateString('fr-FR', { month: 'long' });
        const n = d.enCours.length;
        // trois compartiments : le forfait, ce qui est terminé (et compté), ce qui est en cours
        $('#ecContenu').innerHTML = '<section class="bloc"><div class="bloc-eyebrow">Votre forfait</div>' + jaugeHTML(d) + '</section>'
            + '<section class="bloc"><div class="bloc-h"><div><h2>Terminées en ' + mois + '</h2>'
            + '<span>Elles remplissent votre forfait</span></div>'
            + (d.terminees.length ? '<b class="bloc-total">' + eur(d.encours) + ' HT</b>' : '') + '</div>'
            + (d.terminees.length
                ? '<table class="t"><thead><tr><th>Affaire</th><th>Terminée le</th><th>Montant HT</th></tr></thead><tbody>'
                    + d.terminees.map(ligneTerminee).join('') + '</tbody></table>'
                : '<p class="vide">Aucune affaire terminée ce mois-ci.</p>')
            + '</section>'
            + '<section class="bloc"><div class="bloc-h"><div><h2>En cours</h2>'
            + '<span>' + (n ? n + (n > 1 ? ' affaires' : ' affaire') + ' à l’atelier · sans prix' : 'Rien à l’atelier pour le moment')
            + '</span></div></div>'
            + (n ? '<ul class="affs">' + d.enCours.map(affaireEnCours).join('') + '</ul>' : '')
            + '</section>';
        const aj = $('#btnAjuster');
        if (aj) aj.addEventListener('click', ouvrirForfait);
        $$('[data-date]').forEach(b => b.addEventListener('click', () => {
            const f = $('[data-date-form="' + b.dataset.date + '"]');
            b.hidden = true;
            f.hidden = false;
            f.querySelector('input').focus();
        }));
        $$('[data-com]').forEach(b => b.addEventListener('click', () => {
            const f = $('[data-com-form="' + b.dataset.com + '"]');
            b.hidden = true;
            f.hidden = false;
            f.querySelector('textarea').focus();
        }));
        $$('[data-com-form]').forEach(f => {
            f.querySelector('[data-com-annule]').addEventListener('click', () => {
                f.hidden = true;
                $('[data-com="' + f.dataset.comForm + '"]').hidden = false;
            });
            f.addEventListener('submit', async ev => {
                ev.preventDefault();
                const zone = f.querySelector('textarea'), texte = zone.value.trim();
                if (!texte) { zone.focus(); return; }
                const btn = f.querySelector('button[type="submit"]');
                btn.disabled = true;
                try {
                    donnees = await api('/commentaire', 'POST', { affaireId: f.dataset.comForm, texte: texte });
                    rendreEspace(donnees);
                    $$('.j-barre i').forEach(i => { i.style.transition = 'none'; i.style.width = i.dataset.w + '%'; });
                } catch (e) {
                    btn.disabled = false;
                    zone.setCustomValidity(message(e));
                    zone.reportValidity();
                    zone.addEventListener('input', () => zone.setCustomValidity(''), { once: true });
                }
            });
        });
        $$('[data-date-form]').forEach(f => f.addEventListener('submit', async ev => {
            ev.preventDefault();
            const champ = f.querySelector('input');
            if (!champ.value) { champ.focus(); return; }
            try {
                donnees = await api('/livraison', 'PUT', { affaireId: f.dataset.dateForm, date: champ.value });
                rendreEspace(donnees);
                $$('.j-barre i').forEach(i => { i.style.transition = 'none'; i.style.width = i.dataset.w + '%'; });
            } catch (e) {
                champ.setCustomValidity(message(e));
                champ.reportValidity();
                champ.addEventListener('input', () => champ.setCustomValidity(''), { once: true });
            }
        }));
    }
    // la barre se remplit une fois l'espace à l'écran
    function remplirJauge() {
        requestAnimationFrame(() => requestAnimationFrame(() =>
            $$('.j-barre i').forEach(i => { i.style.width = i.dataset.w + '%'; })));
    }
    async function charger() {
        donnees = await api('/moi');
        rendreEspace(donnees);
        return donnees;
    }
    function erreurChargement(e) {
        $('#ecContenu').innerHTML = '<div class="bloc"><p class="charge">' + esc(message(e))
            + ' <button type="button" class="btn btn-sm" id="btnReessayer">Réessayer</button></p></div>';
        $('#btnReessayer').addEventListener('click', () => charger().then(remplirJauge, erreurChargement));
    }

    // Entrée dans l'espace : la cinématique se joue pendant que les affaires se chargent
    function entrer(depuis) {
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

    /* ═══════════════ fenêtres : Mon compte, forfait ═══════════════ */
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

    function ouvrirForfait() {
        if (!donnees || !donnees.forfait) return;
        $('#fMontant').value = donnees.forfait.montant;
        $('#fErreur').textContent = '';
        ouvrirDialogue('dlgForfait');
        $('#fMontant').focus();
        $('#fMontant').select();
    }
    $('#fForfait').addEventListener('submit', async ev => {
        ev.preventDefault();
        const v = parseFloat(String($('#fMontant').value).replace(',', '.'));
        if (!(v > 0)) { $('#fErreur').textContent = 'Indiquez un montant.'; return; }
        try {
            donnees = await api('/forfait', 'PUT', { montant: v });
            rendreEspace(donnees);
            fermerDialogues();
            remplirJauge();
        } catch (e) { $('#fErreur').textContent = message(e); }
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
            montrer('vEspace');
            remplirJauge();
        } catch (e) {
            versConnexion(e.status === 401 ? '' : message(e));
        }
    })();
})();
