const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const crypto = require('crypto');
admin.initializeApp();
const db = admin.firestore();
const FV = admin.firestore.FieldValue;
const BOT_TOKEN = defineSecret('BOT_TOKEN');
const opt = { secrets: [BOT_TOKEN], cors: true };

const RAR = ['common','uncommon','rare','epic','legendary','mythic','exclusive'];
const ODDS = [60, 22, 11, 5, 1.7, 0.25, 0.05]; // показываются во фронте
const VALUE = [3, 8, 20, 60, 200, 600, 1500];
const LET = 'АВЕКМНОРСТУХ';
const REG = ['01','02','16','22','38','50','52','54','59','63','66','74','78','102','116','124','134','150','161','163','164','174','178','190','193','196','197','199','716','750','777'];
const PREM = ['77','97','99','177','197','199','777','78','98','178'];
const pick = a => a[Math.floor(Math.random() * a.length)];
const rl = () => pick(LET.split(''));
const rd = () => String(Math.floor(Math.random() * 1000)).padStart(3, '0');

function roll() {
  let x = Math.random() * 100, i = 0;
  for (; i < ODDS.length - 1; i++) { if (x < ODDS[i]) break; x -= ODDS[i]; }
  return i;
}
function makePlate(t) {
  let l1 = rl(), l2 = rl() + rl(), d = rd(), r = pick(REG), same;
  if (t === 1) d = pick(['100','200','300','500','700','900']).replace(/^./, c => c) ;
  if (t >= 2) { same = String(1 + Math.floor(Math.random() * 9)); d = same.repeat(3); }
  if (t >= 3) r = pick(PREM);
  if (t >= 4) { d = '777'; }
  if (t >= 5) { l2 = 'ХХ'; l1 = 'Х'; }
  if (t >= 6) { l1 = 'А'; l2 = 'АА'; r = pick(['77','99','97']); }
  return { l1, d, l2, r, country: 'RUS', rarity: RAR[t], value: VALUE[t] };
}
const need = req => { if (!req.auth) throw new HttpsError('unauthenticated', 'Войдите через Telegram'); return req.auth.uid; };

// --- Авторизация: проверка подписи Telegram initData ---
exports.authTelegram = onCall(opt, async req => {
  const p = new URLSearchParams(req.data.initData || '');
  const hash = p.get('hash'); p.delete('hash');
  const str = [...p.entries()].sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN.value()).digest();
  const calc = crypto.createHmac('sha256', secret).update(str).digest('hex');
  if (!hash || calc !== hash) throw new HttpsError('permission-denied', 'Неверная подпись Telegram');
  if (Date.now() / 1000 - Number(p.get('auth_date')) > 86400) throw new HttpsError('permission-denied', 'Сессия устарела');
  const tu = JSON.parse(p.get('user')); const uid = 'tg' + tu.id;
  const ref = db.doc('users/' + uid);
  if (!(await ref.get()).exists) {
    await ref.set({ tgId: tu.id, name: tu.username || tu.first_name || 'Collector', balance: 10, free: 100, windowStart: 0, streak: 0, lastDaily: '', createdAt: FV.serverTimestamp() });
    await db.doc('profiles/' + uid).set({ name: tu.username || tu.first_name || 'Collector', plateCount: 0, value: 0 });
  }
  return { token: await admin.auth().createCustomToken(uid) };
});

// --- Крутка (серверный рандом) ---
exports.spin = onCall(async req => {
  const uid = need(req);
  return db.runTransaction(async t => {
    const ur = db.doc('users/' + uid), u = (await t.get(ur)).data(), now = Date.now();
    let free = u.free, ws = u.windowStart, bal = u.balance;
    if (now - ws >= 3600000) { free = 100; ws = now; }
    if (free > 0) free--; else if (bal >= 1) bal--; else throw new HttpsError('failed-precondition', 'Нет попыток и лавров');
    const plate = makePlate(roll()); const pr = db.collection('plates').doc();
    t.set(pr, { ...plate, owner: uid, status: 'owned', createdAt: FV.serverTimestamp() });
    t.update(ur, { free, windowStart: ws, balance: bal });
    t.update(db.doc('profiles/' + uid), { plateCount: FV.increment(1), value: FV.increment(plate.value) });
    return { id: pr.id, ...plate };
  });
});

// --- Продажа банку за 70% ---
exports.sellToBank = onCall(async req => {
  const uid = need(req), id = req.data.plateId;
  return db.runTransaction(async t => {
    const pr = db.doc('plates/' + id), p = (await t.get(pr)).data();
    if (!p || p.owner !== uid || p.status !== 'owned') throw new HttpsError('failed-precondition', 'Номер недоступен');
    const gain = Math.max(1, Math.round(p.value * 0.7));
    t.delete(pr);
    t.update(db.doc('users/' + uid), { balance: FV.increment(gain) });
    t.update(db.doc('profiles/' + uid), { plateCount: FV.increment(-1), value: FV.increment(-p.value) });
    return { gain };
  });
});

// --- Рынок ---
exports.listPlate = onCall(async req => {
  const uid = need(req), { plateId } = req.data, price = Math.floor(Number(req.data.price));
  if (!(price >= 1 && price <= 1000000)) throw new HttpsError('invalid-argument', 'Цена от 1 до 1 000 000');
  return db.runTransaction(async t => {
    const pr = db.doc('plates/' + plateId), p = (await t.get(pr)).data();
    const u = (await t.get(db.doc('users/' + uid))).data();
    if (!p || p.owner !== uid || p.status !== 'owned') throw new HttpsError('failed-precondition', 'Номер недоступен');
    const lr = db.collection('listings').doc();
    t.set(lr, { plateId, seller: uid, sellerName: u.name, price, status: 'active', plate: { l1: p.l1, d: p.d, l2: p.l2, r: p.r, country: p.country, rarity: p.rarity }, createdAt: FV.serverTimestamp() });
    t.update(pr, { status: 'listed', listingId: lr.id });
    return { id: lr.id };
  });
});
exports.cancelListing = onCall(async req => {
  const uid = need(req);
  return db.runTransaction(async t => {
    const lr = db.doc('listings/' + req.data.listingId), l = (await t.get(lr)).data();
    if (!l || l.seller !== uid || l.status !== 'active') throw new HttpsError('failed-precondition', 'Лот недоступен');
    t.update(lr, { status: 'cancelled' });
    t.update(db.doc('plates/' + l.plateId), { status: 'owned', listingId: FV.delete() });
    return { ok: true };
  });
});
exports.buyListing = onCall(async req => {
  const uid = need(req);
  return db.runTransaction(async t => {
    const lr = db.doc('listings/' + req.data.listingId), l = (await t.get(lr)).data();
    if (!l || l.status !== 'active') throw new HttpsError('failed-precondition', 'Лот уже продан или снят');
    if (l.seller === uid) throw new HttpsError('failed-precondition', 'Это ваш лот');
    const br = db.doc('users/' + uid), b = (await t.get(br)).data();
    if (b.balance < l.price) throw new HttpsError('failed-precondition', 'Не хватает лавров');
    const pr = db.doc('plates/' + l.plateId), p = (await t.get(pr)).data();
    const fee = Math.max(1, Math.round(l.price * 0.1)); // комиссию платит продавец
    t.update(br, { balance: FV.increment(-l.price) });
    t.update(db.doc('users/' + l.seller), { balance: FV.increment(l.price - fee) });
    t.update(pr, { owner: uid, status: 'owned', listingId: FV.delete() });
    t.update(lr, { status: 'sold', buyer: uid, soldAt: FV.serverTimestamp() });
    t.update(db.doc('profiles/' + uid), { plateCount: FV.increment(1), value: FV.increment(p.value) });
    t.update(db.doc('profiles/' + l.seller), { plateCount: FV.increment(-1), value: FV.increment(-p.value) });
    return { ok: true };
  });
});

// --- Ежедневная награда (повторно получить нельзя) ---
exports.claimDaily = onCall(async req => {
  const uid = need(req), day = d => d.toISOString().slice(0, 10);
  const today = day(new Date()), yest = day(new Date(Date.now() - 864e5));
  return db.runTransaction(async t => {
    const ur = db.doc('users/' + uid), u = (await t.get(ur)).data();
    if (u.lastDaily === today) throw new HttpsError('failed-precondition', 'Сегодня уже получено');
    const streak = u.lastDaily === yest ? u.streak + 1 : 1;
    const reward = streak % 30 === 0 ? 60 : streak % 7 === 0 ? 19 : 4;
    t.update(ur, { streak, lastDaily: today, balance: FV.increment(reward) });
    return { streak, reward };
  });
});
