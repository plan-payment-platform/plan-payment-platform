require('dotenv').config();
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const Stripe = require('stripe');

const stripe = Stripe(process.env.STRIPE_SECRET_KEY);
const app = express();
const PORT = process.env.PORT || 3000;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;

const DATA_DIR = path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const ORDERS_FILE = path.join(DATA_DIR, 'orders.json');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR, { recursive: true });
if (!fs.existsSync(ORDERS_FILE)) fs.writeFileSync(ORDERS_FILE, '{}');

// ---------- Petite "base de données" JSON (suffisant pour un usage solo/petit volume) ----------
function readOrders() {
  return JSON.parse(fs.readFileSync(ORDERS_FILE, 'utf-8'));
}
function writeOrders(orders) {
  fs.writeFileSync(ORDERS_FILE, JSON.stringify(orders, null, 2));
}

// ---------- Auth basique pour la partie admin ----------
function requireAdmin(req, res, next) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Basic ')) {
    res.set('WWW-Authenticate', 'Basic realm="Admin"');
    return res.status(401).send('Authentification requise');
  }
  const [user, pass] = Buffer.from(auth.split(' ')[1], 'base64').toString().split(':');
  if (user === process.env.ADMIN_USER && pass === process.env.ADMIN_PASSWORD) {
    return next();
  }
  res.set('WWW-Authenticate', 'Basic realm="Admin"');
  return res.status(401).send('Identifiants incorrects');
}

// ---------- Upload des plans ----------
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const orderId = req.orderId;
    const dir = path.join(UPLOAD_DIR, orderId);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => cb(null, file.originalname),
});
const upload = multer({
  storage,
  limits: { fileSize: 200 * 1024 * 1024 }, // 200 Mo
});

// IMPORTANT : la route webhook a besoin du corps brut (raw), donc on la déclare
// AVANT express.json() qui parse tout le reste en JSON.
app.post('/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  const sig = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature invalide :', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const orderId = session.metadata.orderId;
    const orders = readOrders();
    if (orders[orderId]) {
      orders[orderId].paid = true;
      orders[orderId].paidAt = new Date().toISOString();
      writeOrders(orders);
      console.log(`Commande ${orderId} marquée comme payée.`);
    }
  }

  res.json({ received: true });
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Page admin ----------
app.get('/admin', requireAdmin, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/admin/orders', requireAdmin, (req, res) => {
  res.json(readOrders());
});

// Middleware pour générer l'orderId avant multer (pour nommer le dossier d'upload)
app.post('/admin/create-order', requireAdmin, (req, res, next) => {
  req.orderId = uuidv4();
  next();
}, upload.single('plan'), (req, res) => {
  const { clientName, clientEmail, description, price } = req.body;
  const priceCents = Math.round(parseFloat(price) * 100);

  if (!req.file || !priceCents || priceCents <= 0) {
    return res.status(400).json({ error: 'Fichier et prix requis.' });
  }

  const orders = readOrders();
  orders[req.orderId] = {
    id: req.orderId,
    clientName: clientName || '',
    clientEmail: clientEmail || '',
    description: description || '',
    priceCents,
    filename: req.file.originalname,
    paid: false,
    createdAt: new Date().toISOString(),
  };
  writeOrders(orders);

  res.json({
    orderId: req.orderId,
    paymentLink: `${BASE_URL}/pay/${req.orderId}`,
  });
});

// ---------- Infos publiques d'une commande (pas de fichier ici) ----------
app.get('/api/order/:orderId', (req, res) => {
  const orders = readOrders();
  const order = orders[req.params.orderId];
  if (!order) return res.status(404).json({ error: 'Commande introuvable' });
  res.json({
    clientName: order.clientName,
    description: order.description,
    priceCents: order.priceCents,
    filename: order.filename,
    paid: order.paid,
  });
});

// ---------- Création de la session de paiement Stripe ----------
app.post('/api/create-checkout-session/:orderId', async (req, res) => {
  const orders = readOrders();
  const order = orders[req.params.orderId];
  if (!order) return res.status(404).json({ error: 'Commande introuvable' });
  if (order.paid) return res.status(400).json({ error: 'Déjà payée' });

  try {
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      payment_method_types: ['card'],
      line_items: [{
        price_data: {
          currency: 'eur',
          product_data: {
            name: `Solde - ${order.description || order.filename}`,
          },
          unit_amount: order.priceCents,
        },
        quantity: 1,
      }],
      metadata: { orderId: req.params.orderId },
      success_url: `${BASE_URL}/success/${req.params.orderId}`,
      cancel_url: `${BASE_URL}/pay/${req.params.orderId}`,
      customer_email: order.clientEmail || undefined,
    });
    res.json({ url: session.url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Erreur lors de la création du paiement' });
  }
});

// ---------- Pages client ----------
app.get('/pay/:orderId', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'pay.html'));
});
app.get('/success/:orderId', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'success.html'));
});

// ---------- Téléchargement sécurisé (uniquement si payé) ----------
app.get('/download/:orderId', (req, res) => {
  const orders = readOrders();
  const order = orders[req.params.orderId];
  if (!order) return res.status(404).send('Commande introuvable');
  if (!order.paid) return res.status(402).send('Paiement non confirmé pour le moment.');

  const filePath = path.join(UPLOAD_DIR, req.params.orderId, order.filename);
  if (!fs.existsSync(filePath)) return res.status(404).send('Fichier introuvable');
  res.download(filePath, order.filename);
});

app.listen(PORT, () => {
  console.log(`Serveur lancé sur ${BASE_URL}`);
});
