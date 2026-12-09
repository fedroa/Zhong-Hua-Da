/* =====================================================================
   TAMBAHAN GOOGLE APPS SCRIPT — Kurs pasar yang lebih sering diperbarui
   + status Sold Out flash sale
   ---------------------------------------------------------------------
   File ini MENGGANTIKAN promo-soldout.gs sebelumnya (isinya sudah termasuk).
   Kalau kamu sudah menempel promo-soldout.gs, hapus kode itu lalu tempel
   file ini sebagai gantinya.

   CARA PASANG (sekitar 3 menit):
   1. Buka Apps Script milikmu, tempel SEMUA kode di bawah ini.
   2. Di fungsi doPost milikmu, tepat setelah data pesanan di-parse
      (variabel payload, misalnya `data`), pastikan ada SATU baris:
          markPromoIfSold_(data);
   3. Kalau kamu sudah punya fungsi doGet sendiri, hapus doGet di bawah ini
      dan pindahkan isinya (bagian `promoStatus` dan `kurs`) ke doGet-mu.
      Satu proyek hanya boleh punya satu doGet.
   4. Kalau script ini TIDAK terikat ke spreadsheet pesananmu (dibuat dari
      script.google.com, bukan dari menu Extensions > Apps Script di sheet),
      isi KURS_SHEET_ID di bawah dengan ID spreadsheet-mu (potongan panjang
      di URL antara /d/ dan /edit).
   5. Jalankan fungsi testKurs() sekali dari editor (izinkan akses yang
      diminta). Lihat hasilnya di View > Logs: harus tercetak kurs CNY→IDR.
   6. Deploy ulang: Deploy > Manage deployments > ikon pensil > Version:
      "New version" > Deploy. URL /exec-nya tetap sama.

   CARA KERJA KURS: script menaruh rumus =GOOGLEFINANCE("CURRENCY:CNYIDR")
   di sheet bernama "Kurs" (dibuat otomatis), membaca hasilnya, lalu
   menyimpannya 5 menit supaya banyak pengunjung tidak membebani Google.
   Data GOOGLEFINANCE mengikuti kurs Google dan bisa tertunda sampai ±20
   menit. Kalau script ini gagal/belum dipasang, situs otomatis memakai
   open.er-api.com (hanya diperbarui sekali sehari).
===================================================================== */

var KURS_SHEET_ID = '';          // kosongkan kalau script terikat ke spreadsheet pesanan
var KURS_CACHE_KEY = 'KURS_CNY_IDR';
var KURS_CACHE_SECONDS = 300;    // simpan 5 menit

/* ---------------------------------------------------------------------
   doGet: melayani ?action=promoStatus dan ?action=kurs (format JSONP)
--------------------------------------------------------------------- */
function doGet(e) {
  var p = (e && e.parameter) || {};

  if (p.action === 'promoStatus') {
    return jsonOut_(p, { sold: getSoldMap_() });
  }
  if (p.action === 'kurs') {
    var k = getKursPasar_();
    return jsonOut_(p, k ? { ok: true, rate: k.rate, source: k.source, ts: k.ts } : { ok: false });
  }
  return ContentService.createTextOutput('OK');
}

function jsonOut_(p, obj) {
  var out = JSON.stringify(obj);
  // JSONP: nama callback hanya boleh huruf/angka/_/$ (cegah injeksi)
  if (p.callback && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(p.callback)) {
    return ContentService.createTextOutput(p.callback + '(' + out + ')')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------------------------------------------------------------
   KURS PASAR CNY → IDR
--------------------------------------------------------------------- */
function getKursPasar_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get(KURS_CACHE_KEY);
  if (hit) {
    try { return JSON.parse(hit); } catch (e) {}
  }
  var rate = null;
  try { rate = kursDariGoogleFinance_(); } catch (e) { Logger.log('GOOGLEFINANCE gagal: ' + e); }
  if (!(rate > 1500 && rate < 5000)) return null;   // pagar waras
  var result = { rate: rate, source: 'Google Finance', ts: Date.now() };
  cache.put(KURS_CACHE_KEY, JSON.stringify(result), KURS_CACHE_SECONDS);
  return result;
}

function getKursSheet_() {
  var ss = KURS_SHEET_ID ? SpreadsheetApp.openById(KURS_SHEET_ID) : SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Kurs');
  if (!sh) sh = ss.insertSheet('Kurs');
  return sh;
}

function kursDariGoogleFinance_() {
  var sh = getKursSheet_();
  var cell = sh.getRange('A1');
  cell.setFormula('=GOOGLEFINANCE("CURRENCY:CNYIDR")');
  SpreadsheetApp.flush();
  for (var i = 0; i < 8; i++) {          // data kadang butuh beberapa detik
    var v = cell.getValue();
    if (typeof v === 'number' && v > 0) return v;
    Utilities.sleep(700);
    SpreadsheetApp.flush();
  }
  return null;
}

// Jalankan manual dari editor untuk memeriksa kurs bisa terbaca.
function testKurs() {
  CacheService.getScriptCache().remove(KURS_CACHE_KEY);
  Logger.log('Hasil: ' + JSON.stringify(getKursPasar_()));
}

/* ---------------------------------------------------------------------
   FLASH SALE SOLD OUT (per barang)
--------------------------------------------------------------------- */
var PROMO_MAP_KEY = 'PROMO_SOLD_MAP';      // { "id-barang": "kode-pesanan", ... }
var LEGACY_KEY = 'PROMO_SOLD_ORDER';        // versi lama (satu status untuk semua)
var LEGACY_PROMO_ID = 'proya-intensive-1';  // barang yang dulu memakai status lama

function getSoldMap_() {
  var props = PropertiesService.getScriptProperties();
  var map = {};
  try { map = JSON.parse(props.getProperty(PROMO_MAP_KEY) || '{}'); } catch (e) { map = {}; }
  var legacy = props.getProperty(LEGACY_KEY);
  if (legacy && !map[LEGACY_PROMO_ID]) map[LEGACY_PROMO_ID] = legacy;
  return map;
}

// Panggil dari doPost: tandai tiap barang flash sale di pesanan sebagai terjual.
// Memakai lock supaya dua pesanan yang masuk bersamaan tidak saling menimpa;
// kode pesanan PERTAMA yang tersimpan sebagai pemenang barang itu.
function markPromoIfSold_(payload) {
  var ids = [];
  (payload.items || []).forEach(function (it) {
    if (it.promoId && ids.indexOf(it.promoId) === -1) ids.push(it.promoId);
  });
  if (!ids.length) return;
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var props = PropertiesService.getScriptProperties();
    var map = getSoldMap_();
    ids.forEach(function (id) {
      if (!map[id]) map[id] = String(payload.orderCode || 'unknown');
    });
    props.setProperty(PROMO_MAP_KEY, JSON.stringify(map));
  } finally {
    lock.releaseLock();
  }
}

// Buka satu barang lagi: ganti ID di bawah, lalu jalankan dari editor.
function resetPromo(id) {
  id = id || 'mesin-cuci-mini-1';
  var props = PropertiesService.getScriptProperties();
  var map = getSoldMap_();
  delete map[id];
  props.setProperty(PROMO_MAP_KEY, JSON.stringify(map));
  if (id === LEGACY_PROMO_ID) props.deleteProperty(LEGACY_KEY);
}

// Buka semua barang flash sale.
function resetAllPromos() {
  var props = PropertiesService.getScriptProperties();
  props.deleteProperty(PROMO_MAP_KEY);
  props.deleteProperty(LEGACY_KEY);
}

// Opsional: lihat siapa (kode pesanan) yang memenangkan tiap barang.
function whoGotPromo() {
  Logger.log(JSON.stringify(getSoldMap_()));
}
