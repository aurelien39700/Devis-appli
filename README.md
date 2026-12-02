# Suivi d'affaires SOMEPRE

Application web de suivi des affaires, des heures pointées par poste et des
devis client.

**Production** : https://somepre-suivi.onrender.com/

## Démarrage

Il faut une base PostgreSQL (voir [DEPLOIEMENT-RENDER.md](DEPLOIEMENT-RENDER.md)
pour une base locale avec Docker).

```bash
npm install
export DATABASE_URL=postgres://postgres:devis@localhost:5432/devis
npm run migrate   # première fois : importe data.json
npm start         # http://localhost:10000
```

Le schéma est créé automatiquement au démarrage du serveur.

## Structure

```
├── server.js                         # API REST (Express)
├── serveur/
│   ├── securite.js                   # Mots de passe chiffrés, sessions, limitation des essais
│   └── espace.js                     # API de l'espace client et des accès clients
├── db/
│   ├── schema.sql                    # Schéma PostgreSQL
│   ├── index.js                      # Connexion, transactions
│   └── repo.js                       # Lectures et mise en forme JSON de l'API
├── scripts/migrate-json-to-postgres.js   # Import de data.json
├── index.html + atelier.js           # Application principale
├── devis_app.html + devis-app.js     # Éditeur de devis
├── espace.html + espace.js           # Espace client (/espace)
├── client.html                       # Page publique du devis (lien par token)
└── data.json                         # Archive des données avant PostgreSQL
```

## Données

| Table | Contenu |
|---|---|
| `users` | Comptes (le compte `Admin` est obligatoire) |
| `clients`, `contacts` | Clients et leurs interlocuteurs |
| `affaires` | Affaires, statut `brouillon` → `envoye` → `en_cours` → `terminee` → `archivee` |
| `postes` | Postes de travail : taux facturé, coût, machine, ordre |
| `entries` | Heures pointées (affaire, poste, utilisateur) |
| `devis`, `devis_lignes` | Un devis par affaire, lignes travail / machine / achat |
| `fournisseurs`, `achats_biblio` | Libellés proposés dans le devis |
| `entreprise` | Coordonnées imprimées sur les devis |
| `acces_clients` | Comptes de l'espace client (un par interlocuteur) |
| `sessions` | Sessions ouvertes, atelier ou espace client (empreinte du jeton) |

Le forfait de maintenance mensuel d'un client est sur `clients.forfait_mensuel`.

Supprimer une affaire supprime ses heures et son devis (clés étrangères en
cascade).

## Authentification

Tout est vérifié par le serveur : le mot de passe n'est jamais envoyé au
navigateur, la connexion ouvre une session (cookie HttpOnly) et toute l'API
de l'atelier la demande. Les mots de passe sont enregistrés chiffrés (scrypt) ;
ceux encore en clair d'avant sont chiffrés à la connexion suivante. Après 8
essais ratés, la connexion est bloquée 15 minutes.

- **Admin** : code `ADMIN` à l'installation, à changer dans Gestion ›
  Utilisateurs (l'appli le rappelle tant qu'il n'est pas changé)
- **Utilisateurs** : créés via l'interface ; sans droits admin, ils ne
  modifient que leurs propres saisies (et peuvent créer une affaire depuis
  le pointage)
- **Espace client** (`/espace`) : un accès par interlocuteur, créé dans
  Gestion › Accès clients avec un lien d'invitation (le client choisit son
  mot de passe). Le client voit ses affaires en cours sans prix, avec la
  livraison estimée (sans date, il peut en indiquer une), et les affaires
  terminées du mois avec leur montant HT, qui remplissent la jauge de son
  forfait. Jamais le détail du pointage. Il peut changer son mot de passe
  et ajuster son forfait.

Les anciennes interfaces `v1.html`, `v2.html` et `devis_v1.html` comparaient
le mot de passe dans le navigateur : elles ne peuvent plus se connecter.

## Déploiement

Render.com (application) + Neon (base PostgreSQL gratuite) : voir [DEPLOIEMENT-RENDER.md](DEPLOIEMENT-RENDER.md).
