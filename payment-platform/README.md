# Plateforme de déblocage de plans après paiement

Petite application qui te permet d'envoyer un plan 2D/3D à un client et de ne débloquer
le téléchargement qu'une fois le solde payé (via Stripe).

## Comment ça marche

1. Tu vas sur `/admin` (protégé par mot de passe), tu déposes le fichier du plan, tu
   indiques le nom du client et le montant du solde restant.
2. L'app te donne un lien unique du type `https://ton-site.com/pay/xxxx-xxxx`.
3. Tu envoies ce lien au client (par email, SMS, etc.) — **jamais le fichier directement**.
4. Le client clique sur "Payer maintenant", saisit sa carte sur la page Stripe (sécurisée,
   tu ne manipules jamais ses données bancaires).
5. Dès que Stripe confirme le paiement, un webhook prévient ton serveur, la commande passe
   en "payée", et le bouton de téléchargement apparaît automatiquement chez le client.

Le fichier n'est **jamais accessible** tant que `paid` n'est pas `true` en base — même si
quelqu'un devine ou partage le lien de la commande.

## Mise en route en local (pour tester)

```bash
cd payment-platform
npm install
cp .env.example .env
# renseigne STRIPE_SECRET_KEY (clé de TEST pour commencer, elle commence par sk_test_)
npm start
```

Le site tourne alors sur `http://localhost:3000`.

Pour tester les webhooks en local, installe le [Stripe CLI](https://stripe.com/docs/stripe-cli)
puis lance :
```bash
stripe listen --forward-to localhost:3000/webhook
```
Il t'affichera un `whsec_...` à mettre dans ton `.env`.

Utilise une [carte de test Stripe](https://stripe.com/docs/testing) comme `4242 4242 4242 4242`
(n'importe quelle date future, n'importe quel CVC) pour simuler un paiement.

## Mise en ligne (production)

Il te faut un hébergeur qui garde un **disque persistant** (les fichiers uploadés doivent
rester stockés) — évite les plateformes 100% "serverless" comme Vercel pour cette raison.
Recommandé, simple et pas cher pour commencer :

- **Render.com** (Web Service, plan gratuit ou ~7$/mois avec disque persistant)
- **Railway.app**
- Un petit VPS (Hetzner, OVH...) si tu es à l'aise avec ça

Étapes générales :

1. Crée un compte [Stripe](https://stripe.com) (vérification d'identité nécessaire pour
   recevoir de vrais paiements).
2. Dans le Dashboard Stripe, récupère ta **clé secrète live** (`sk_live_...`).
3. Déploie ce dossier sur ton hébergeur, configure les variables d'environnement du
   fichier `.env.example` (avec ta vraie `BASE_URL` une fois le site en ligne).
4. Dans Stripe > Développeurs > Webhooks, ajoute un endpoint :
   `https://ton-site.com/webhook`, événement `checkout.session.completed`.
   Stripe te donne alors le `STRIPE_WEBHOOK_SECRET` à mettre dans tes variables d'environnement.
5. Change `ADMIN_USER` et `ADMIN_PASSWORD` avec un vrai mot de passe fort.

## Limites à connaître (usage MVP / petit volume)

- Les commandes sont stockées dans un simple fichier JSON (`data/orders.json`) — largement
  suffisant pour un usage solo avec quelques commandes par semaine, mais pas fait pour un
  gros volume simultané. Si ton activité grossit, on pourra migrer vers une vraie base
  (Postgres/SQLite).
- L'authentification admin est basique (login/mot de passe HTTP). Correct pour un usage
  perso, à renforcer si plusieurs personnes y accèdent.
- Pense à faire des sauvegardes régulières du dossier `uploads/` et `data/`.
