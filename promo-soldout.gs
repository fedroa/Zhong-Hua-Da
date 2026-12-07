/* =====================================================================
   FLASH SALE SOLD OUT — tambahan untuk Google Apps Script yang sudah ada
   ---------------------------------------------------------------------
   Fungsinya: begitu ada pesanan yang memuat barang flash sale, barang itu
   ditandai terjual (disimpan per barang di Script Properties). Situs
   membaca status ini lewat ?action=promoStatus, jadi semua pengunjung
   langsung melihat "Sold Out" pada barang tersebut.

   CARA PASANG (sekitar 2 menit):
   1. Buka Apps Script milikmu, tempel SEMUA kode di bawah ini.
      (Kalau kamu sudah menempel versi sebelumnya, GANTI dengan yang ini —
      statusnya sekarang per barang, bukan satu untuk semua.)
   2. Di fungsi doPost milikmu, tepat setelah data pesanan di-parse
      (variabel yang berisi objek payload, misalnya `data`), tambahkan
      SATU baris:
          markPromoIfSold_(data);
   3. Kalau kamu sudah punya fungsi doGet, gabungkan: pindahkan bagian
      `if (p.action === 'promoStatus') {...}` ke doGet-mu, lalu hapus
      doGet di bawah ini (satu proyek hanya boleh punya satu doGet).
   4. Deploy ulang: Deploy > Manage deployments > ikon pensil > Version:
      "New version" > Deploy. URL /exec-nya tetap sama.

   MEMBUKA BARANG LAGI (mis. pesanan batal / belum dibayar):
   edit ID barangnya di resetPromo('id-barang') lalu jalankan sekali,
   atau jalankan resetAllPromos(). Setelah itu ganti `id` barang itu di
   script.js (mis. "mesin-cuci-mini-2") supaya penanda di browser
   pembeli sebelumnya juga ikut bersih.
===================================================================== */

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

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (p.action === 'promoStatus') {
    var out = JSON.stringify({ sold: getSoldMap_() });
    // JSONP: nama callback hanya boleh huruf/angka/_/$ (cegah injeksi)
    if (p.callback && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(p.callback)) {
      return ContentService.createTextOutput(p.callback + '(' + out + ')')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return ContentService.createTextOutput(out)
      .setMimeType(ContentService.MimeType.JSON);
  }
  return ContentService.createTextOutput('OK');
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
