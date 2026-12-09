/* =====================================================================
   ZHONG HUA DA — script.js
   Kalkulator estimasi biaya (kurs + ongkir + bea masuk) untuk pembeli,
   dan form order yang mencatat ke Google Sheets lalu menampilkan info
   transfer ke rekening BCA di halaman (tanpa mengirim apa pun ke
   WhatsApp secara otomatis).

   ⚠️ PENTING UNTUK ADMIN — atur sebelum upload ke GitHub:
   1. BCA_ACCOUNT_NUMBER / BCA_ACCOUNT_NAME → data rekening BCA-mu
   2. SHEET_WEBHOOK_URL   → URL Web App Google Apps Script (lihat
                             google-apps-script.gs & README.md untuk cara
                             membuatnya, TERMASUK cara debug kalau data
                             tidak masuk ke spreadsheet)
   3. ADMIN_SETTINGS      → tarif ongkir, fee, dan pajak yang kamu pakai.
                             Ini SENGAJA tidak dibuat jadi kolom isian di
                             halaman, supaya pembeli tidak bisa mengubah
                             angkanya sendiri lewat form.

   Catatan jujur: karena ini situs statis (client-side), seseorang yang
   membuka DevTools browser tetap bisa melihat/mengubah nilai-nilai ini
   sebelum submit. Menyembunyikannya dari tampilan menghentikan mayoritas
   percobaan iseng, tapi bukan pengaman mutlak — selalu cocokkan mutasi
   rekening dengan kode pesanan di spreadsheet sebelum memproses barang.
===================================================================== */

const BCA_ACCOUNT_NUMBER = "1411210001"; // TODO: ganti dengan nomor rekening BCA-mu
const BCA_ACCOUNT_NAME = "FEDRO ANDREANTO"; // TODO: ganti dengan nama sesuai buku tabungan

const JAGO_ACCOUNT_NUMBER = "100995200459"; // TODO: ganti dengan nomor rekening Bank Jago-mu
const JAGO_ACCOUNT_NAME = "FEDRO ANDREANTO"; // TODO: ganti dengan nama sesuai buku tabungan

const SHEET_WEBHOOK_URL = "https://script.google.com/macros/s/AKfycbxvBRZ4JN2haWOB7Tml8GkwiZg6AQW_lnOufbS2Yb8yr6UguhTBrUh-OcAeHijcSisOmw/exec";


const ADMIN_SETTINGS = {
  kursMarginPerYuan: 50, // Rp ditambahkan ke kurs pasar acuan → mendekati kurs jual BCA
  ongkirModalPerKg: 42000, // biaya ongkir asli dari forwarder (privat, untuk catatan internal)
  ongkirJualPerKg: 50000, // yang ditagihkan ke pembeli
  feeMode: "percent", // 'percent' | 'flat-item' | 'flat-order'
  feeValue: 10,
  feeLabel: "10% dari harga barang (min. Rp5.000/pesanan)",
  feeMinPerOrder: 5000, // fee minimum per pesanan, supaya pesanan kecil tetap ada untungnya
  minOrderYuan: 30, // minimal nilai barang per pesanan (¥); di bawah ini form tidak bisa dikirim
  asuransiPct: 1, // dibebankan sbg biaya modal internal, tidak ditagihkan terpisah
  deMinimisIDR: 50000, // batas bebas bea masuk ≈ US$3 (nilai barang/FOB per kiriman), bukan CIF
  ppnPct: 11,
  // Bea masuk & PPh impor kini ditentukan per kategori (lihat CATEGORIES),
  // mengikuti PMK 4/2025 untuk barang kiriman. Status NPWP tidak lagi
  // memengaruhi tarif, jadi pilihan NPWP sudah dihapus dari halaman.
};

/* Kategori barang. `forcedTax=true` artinya kategori ini SELALU kena
   bea masuk & pajak impor berapa pun nilainya (mengikuti ketentuan
   Bea Cukai untuk tas, sepatu, dan produk tekstil). */
/* bm = bea masuk (%), pph = PPh Pasal 22 impor (%), sesuai PMK 4/2025:
   - tekstil, tas, sepatu : bea masuk 25%, PPh 5%
   - kosmetik             : bea masuk 15%, PPh 5%
   - kategori lain        : bea masuk flat 7,5% (di atas batas bebas bea), tanpa PPh
   PPN 11% berlaku untuk semuanya (ADMIN_SETTINGS.ppnPct). */
const CATEGORIES = [
  { value: "umum", label: "Umum / Lainnya", forcedTax: false, bm: 7.5, pph: 0 },
  { value: "tekstil", label: "Pakaian & Tekstil", forcedTax: true, bm: 25, pph: 5 },
  { value: "sepatu-tas", label: "Sepatu & Tas", forcedTax: true, bm: 25, pph: 5 },
  { value: "elektronik", label: "Elektronik & Gadget", forcedTax: false, bm: 7.5, pph: 0 },
  { value: "kosmetik", label: "Kosmetik & Skincare", forcedTax: true, bm: 15, pph: 5 },
  { value: "mainan", label: "Mainan & Aksesoris", forcedTax: false, bm: 7.5, pph: 0 },
];

/* ---------------------------------------------------------------------
   FLASH SALE — DAFTAR BARANG
   Untuk menambah barang: salin satu objek di PROMOS, ganti isinya, selesai.
   Kartu di halaman dibuat otomatis. Kalau `images` berisi lebih dari satu
   foto, kartunya otomatis jadi slide (geser / tombol panah).

   Harga promo = harga barang (¥ × kurs jual hari ini) + biaya pengiriman
   tetap (shippingPerPcs). Tidak ada fee jastip, dan bea cukai & pajak impor
   ditanggung admin (tidak ditagihkan ke pembeli, tapi tetap dihitung sebagai
   modal di calculate()).

   Field:
   id             : unik & tetap (dipakai untuk status sold out)
   name           : nama di daftar barang kalkulator & pesanan
   title / titleZh: judul di kartu (Indonesia / Mandarin)
   label          : tulisan kecil di samping lencana (brand)
   desc, points   : deskripsi singkat & poin-poin singkat (chip)
   images         : daftar foto
   category       : value dari CATEGORIES (menentukan tarif bea & modal)
   priceOrigin    : harga ¥ per pcs   (null = "segera diumumkan", tombol mati)
   weight         : berat kg per pcs  (untuk menghitung modal ongkir)
   shippingPerPcs : pengiriman yang ditagihkan ke pembeli, Rp per pcs
   stock          : jumlah tersedia (pembeli tak bisa memesan lebih)
   soldOut        : true = tutup manual
   badge / note   : opsional
--------------------------------------------------------------------- */
const PROMO_DEFAULT_NOTE =
  "Bea cukai & pajak impor kami yang tanggung. Berlaku sampai 31 Desember 2026.";

const PROMOS = [
  {
    id: "proya-intensive-1",
    name: "PROYA Intensive Moisturizing Cream",
    title: "Intensive Moisturizing Cream",
    titleZh: "密集保湿精粹霜",
    label: "珀莱雅 · PROYA",
    desc: "Krim pelembap bertekstur ringan. Menurut deskripsi toko: tidak lengket dan cocok untuk berbagai jenis kulit.",
    points: [],
    images: ["proya-intensive-moisturizing.jpg"],
    category: "kosmetik",
    priceOrigin: 42,
    weight: 0.2,
    shippingPerPcs: 30000,
    stock: 1,
    soldOut: false,
  },
  {
    id: "mesin-cuci-mini-1",
    name: "Mesin Cuci Mini Portable",
    title: "Mesin Cuci Mini Portable",
    titleZh: "迷你小型洗衣机",
    label: "Gadget rumah tangga",
    desc: "Bye-bye cuci kaos kaki manual! Masukkan, biarkan berputar — tangan bebas, kain tetap lembut.",
    points: [
      "Tanpa instalasi",
      "Portabel & hemat tempat",
      "2 level pengaturan",
      "Suara halus",
      "Cocok untuk pakaian dalam, kaos kaki, handuk kecil",
    ],
    images: ["flash-mesin-cuci-1.jpg", "flash-mesin-cuci-2.jpg"],
    category: "elektronik",
    priceOrigin: 34.9,
    weight: 0.6, // TODO: perkiraan berat paket (kg) — sesuaikan; hanya dipakai untuk hitung modal ongkir
    shippingPerPcs: 30000, // TODO: sama dengan flash sale PROYA; sesuaikan kalau ongkirnya beda
    stock: 1,
    soldOut: false,
  },
];

function getPromo(id) {
  return PROMOS.find((p) => p.id === id);
}
function promoReady(p) {
  return (
    Number.isFinite(p.priceOrigin) && p.priceOrigin > 0 &&
    Number.isFinite(p.weight) && p.weight > 0 &&
    Number.isFinite(p.shippingPerPcs) && p.shippingPerPcs >= 0
  );
}

/* Kurs berjalan — diisi oleh refreshKursOtomatis(). kursModal adalah
   kurs pasar acuan mentah; kursJual = kursModal + margin tetap admin. */
let currentKurs = { modal: 0, jual: 0, lastUpdated: null };

let itemIdCounter = 0;

function createItemRow(prefill = {}) {
  const id = ++itemIdCounter;
  const tr = document.createElement("tr");
  tr.dataset.id = id;

  const categoryOptions = CATEGORIES.map(
    (c) => `<option value="${c.value}">${c.label}</option>`
  ).join("");

  tr.innerHTML = `
    <td class="col-name"><input type="text" class="f-name" placeholder="Contoh: Sweater rajut" value="${prefill.name || ""}"></td>
    <td class="col-cat"><select class="f-cat">${categoryOptions}</select></td>
    <td class="col-price"><input type="number" class="f-price" min="0" step="0.1" value="${prefill.price ?? ""}"></td>
    <td class="col-qty"><input type="number" class="f-qty" min="1" step="1" value="${prefill.qty ?? 1}"></td>
    <td class="col-weight"><input type="number" class="f-weight" min="0" step="0.05" value="${prefill.weight ?? 0.3}"></td>
    <td class="col-del"><button type="button" class="btn-del-row" title="Hapus barang" aria-label="Hapus barang">✕</button></td>
  `;

  tr.querySelector(".btn-del-row").addEventListener("click", () => {
    tr.remove();
    if (!document.getElementById("items-tbody").children.length) {
      addItemRow();
    }
    runCalculation();
  });

  tr.querySelectorAll("input, select").forEach((el) =>
    el.addEventListener("input", runCalculation)
  );

  return tr;
}

function addItemRow(prefill) {
  document.getElementById("items-tbody").appendChild(createItemRow(prefill));
}

/* ---------------------------------------------------------------------
   FORMATTERS
--------------------------------------------------------------------- */
const rupiah = (n) =>
  "Rp " + Math.round(n).toLocaleString("id-ID", { maximumFractionDigits: 0 });

// Khusus kurs: tampilkan 2 desimal supaya sama dengan angka yang dipakai menghitung
const kursFmt = (n) =>
  "Rp " + n.toLocaleString("id-ID", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* ---------------------------------------------------------------------
   READ ITEMS FROM THE TABLE + BUYER'S NPWP STATUS
--------------------------------------------------------------------- */
function readItems() {
  return Array.from(document.querySelectorAll("#items-tbody tr")).map((tr) => {
    const catValue = tr.querySelector(".f-cat").value;
    const category = CATEGORIES.find((c) => c.value === catValue) || CATEGORIES[0];
    return {
      name: tr.querySelector(".f-name").value.trim() || "Barang tanpa nama",
      category,
      priceOrigin: parseFloat(tr.querySelector(".f-price").value) || 0,
      qty: Math.min(
        tr.dataset.promo && getPromo(tr.dataset.promo) ? getPromo(tr.dataset.promo).stock : Infinity,
        Math.max(1, parseInt(tr.querySelector(".f-qty").value, 10) || 1)
      ),
      weight: parseFloat(tr.querySelector(".f-weight").value) || 0,
      promo: tr.dataset.promo || "", // id flash sale, "" = barang biasa
    };
  });
}

/* ---------------------------------------------------------------------
   CORE CALCULATION
   Tarif (kurs, ongkir, fee, bea, PPN, asuransi) semuanya berasal dari
   ADMIN_SETTINGS / currentKurs — TIDAK ada yang bisa diketik ulang oleh
   pembeli. Satu-satunya input pembeli yang memengaruhi tarif pajak
   adalah status NPWP mereka sendiri (itu memang data mereka, bukan
   parameter bisnis).

   Untuk tiap barang:
     1. Konversi harga asal (¥) ke IDR pakai kurs modal & kurs jual.
     2. Hitung ongkir dari total berat barang itu.
     3. Hitung nilai CIF (Cost + Insurance + Freight) versi modal —
        dasar yang dipakai Bea Cukai untuk menghitung pajak.
     4. Bea Masuk (per kategori) & PPh (per kategori) dikenakan kalau nilai
        barang satu kiriman melewati batas bebas bea (≈ US$3) ATAU
        kategorinya selalu kena (pakaian/tas/sepatu/kosmetik). PPN selalu
        dipungut. Semua dihitung berjenjang — lihat CATEGORIES.
     5. Fee jastip dihitung sesuai mode admin.
     6. Harga jual ke pembeli = nilai barang (kurs jual) + ongkir jual
        + pajak (diteruskan apa adanya) + fee jastip.
     7. Modal admin = nilai barang (kurs modal) + ongkir modal +
        asuransi + pajak — dipakai untuk catatan internal di Sheet,
        TIDAK ditampilkan di halaman publik.
--------------------------------------------------------------------- */
function calculate(items) {
  const s = ADMIN_SETTINGS;
  const kursModal = currentKurs.modal;
  const kursJual = currentKurs.jual;

  // Batas bebas bea (≈ US$3) dinilai per kiriman dari nilai barang (FOB), bukan per barang.
  const fobTotalIDR = items.reduce(
    (sum, it) => sum + (it.priceOrigin > 0 ? it.priceOrigin * it.qty * kursModal : 0),
    0
  );
  const diAtasBatasBebas = fobTotalIDR > s.deMinimisIDR;

  let totalBarangJual = 0,
    totalOngkirJual = 0,
    totalPajak = 0,
    totalFee = 0,
    totalModal = 0,
    totalBerat = 0,
    totalYuan = 0,
    nonPromoBarangJual = 0;

  items.forEach((item) => {
    if (!(item.priceOrigin > 0)) return; // baris kosong/belum diisi harganya tidak dihitung
    const nilaiBarangModal = item.priceOrigin * item.qty * kursModal;
    const nilaiBarangJual = item.priceOrigin * item.qty * kursJual;
    const beratTotal = item.weight * item.qty;
    const ongkirModal = beratTotal * s.ongkirModalPerKg;
    const ongkirJual = beratTotal * s.ongkirJualPerKg;
    const asuransi = (nilaiBarangModal * s.asuransiPct) / 100;

    const cif = nilaiBarangModal + ongkirModal + asuransi;
    // Di bawah batas bebas bea: bea masuk & PPh 0, tapi PPN tetap dipungut.
    // Kategori "forcedTax" (pakaian, tas, sepatu, kosmetik) tetap kena tarif khususnya.
    const kenaBea = item.category.forcedTax || diAtasBatasBebas;
    const beaMasuk = kenaBea ? (cif * item.category.bm) / 100 : 0;
    const dasarPajak = cif + beaMasuk;
    const ppn = (dasarPajak * s.ppnPct) / 100;
    const pph = kenaBea ? (dasarPajak * item.category.pph) / 100 : 0;
    const pajak = beaMasuk + ppn + pph;

    let fee = 0;
    if (s.feeMode === "percent") {
      fee = (nilaiBarangModal * s.feeValue) / 100;
    } else if (s.feeMode === "flat-item") {
      fee = s.feeValue * item.qty;
    }
    // flat-order fee is added once, after the loop.

    totalBarangJual += nilaiBarangJual;
    if (item.promo) {
      // Promo: yang ditagih hanya harga barang (kurs) + pengiriman tetap.
      // Pajak & ongkir riil tetap masuk modal di bawah.
      const pr = getPromo(item.promo);
      totalOngkirJual += (pr ? pr.shippingPerPcs : 0) * item.qty;
    } else {
      nonPromoBarangJual += nilaiBarangJual;
      totalOngkirJual += ongkirJual;
      totalPajak += pajak;
      totalFee += fee;
    }
    totalBerat += beratTotal;
    totalYuan += item.priceOrigin * item.qty;
    totalModal += nilaiBarangModal + ongkirModal + asuransi + pajak;
  });

  if (s.feeMode === "flat-order" && nonPromoBarangJual > 0) {
    totalFee += s.feeValue;
  }
  // Fee minimum per pesanan (hanya kalau ada barang non-promo yang berharga)
  if (nonPromoBarangJual > 0) {
    totalFee = Math.max(totalFee, s.feeMinPerOrder || 0);
  }

  const totalTagihanRaw = totalBarangJual + totalOngkirJual + totalPajak + totalFee;
  // Total ditagih persis sesuai hitungan riil, tanpa pembulatan ke Rp500.
  // Dijumlahkan dari baris-baris yang tampil (masing-masing rupiah utuh),
  // supaya total di layar = jumlah barisnya = nominal yang ditransfer.
  const totalTagihan =
    Math.round(totalBarangJual) + Math.round(totalOngkirJual) + Math.round(totalPajak) + Math.round(totalFee);
  const totalUntung = totalTagihan - totalModal;
  const marginPct = totalTagihan > 0 ? (totalUntung / totalTagihan) * 100 : 0;

  return {
    totalBarangJual,
    totalOngkirJual,
    totalPajak,
    totalFee,
    totalModal,
    totalBerat,
    totalYuan,
    totalTagihan,
    totalUntung,
    marginPct,
  };
}

/* ---------------------------------------------------------------------
   RENDER: tarif info (read-only) + hasil publik + ringkasan form order
--------------------------------------------------------------------- */
function renderRateInfo() {
  document.getElementById("info-kurs").textContent =
    currentKurs.jual > 0 ? kursFmt(currentKurs.jual) + " /¥" : "Memuat...";
  document.getElementById("info-ongkir").textContent =
    rupiah(ADMIN_SETTINGS.ongkirJualPerKg) + " /kg";
  document.getElementById("info-fee").textContent = ADMIN_SETTINGS.feeLabel;
  document.getElementById("info-pajak").textContent =
    `Bea 7,5–25% + PPN ${ADMIN_SETTINGS.ppnPct}% + PPh 0–5%`;
}

/* ---------------------------------------------------------------------
   KARTU FLASH SALE (dibuat dari PROMOS)
--------------------------------------------------------------------- */
function mk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function buildPromoCard(p) {
  const card = mk("article", "promo-card");
  card.dataset.promoId = p.id;

  // --- foto / slide ---
  const media = mk("div", "promo-media");
  const viewer = mk("div", "promo-viewer");
  media.appendChild(viewer);
  const stamp = mk("span", "promo-stamp", "Sold Out");
  stamp.hidden = true;
  viewer.appendChild(stamp);
  const slides = mk("div", "promo-slides");
  p.images.forEach((src, i) => {
    const img = document.createElement("img");
    img.src = src;
    img.alt = `${p.title} — foto ${i + 1}`;
    img.loading = "lazy";
    slides.appendChild(img);
  });
  viewer.appendChild(slides);
  if (p.images.length > 1) {
    const prev = mk("button", "promo-nav prev", "‹");
    const next = mk("button", "promo-nav next", "›");
    prev.type = next.type = "button";
    prev.setAttribute("aria-label", "Foto sebelumnya");
    next.setAttribute("aria-label", "Foto berikutnya");
    const dots = mk("div", "promo-dots");
    p.images.forEach((_, i) => dots.appendChild(mk("span", i === 0 ? "on" : "")));
    const go = (dir) => slides.scrollBy({ left: dir * slides.clientWidth, behavior: "smooth" });
    prev.addEventListener("click", () => go(-1));
    next.addEventListener("click", () => go(1));
    slides.addEventListener("scroll", () => {
      const i = Math.round(slides.scrollLeft / (slides.clientWidth || 1));
      [...dots.children].forEach((d, k) => d.classList.toggle("on", k === i));
    });
    viewer.append(prev, next, dots);
  }
  card.appendChild(media);

  // --- isi ---
  const body = mk("div", "promo-body");
  const head = mk("div", "promo-head");
  const badge = mk("span", "promo-badge", p.badge || "Flash Sale");
  badge.dataset.defaultText = badge.textContent;
  head.append(badge, mk("span", "promo-brand", p.label || ""));
  body.appendChild(head);

  const h = mk("h3", "", p.title);
  if (p.titleZh) h.appendChild(mk("small", "", p.titleZh));
  body.appendChild(h);
  if (p.desc) body.appendChild(mk("p", "promo-desc", p.desc));
  if (p.points && p.points.length) {
    const chips = mk("ul", "promo-chips");
    p.points.forEach((t) => chips.appendChild(mk("li", "", t)));
    body.appendChild(chips);
  }

  const price = mk("ul", "promo-price");
  if (promoReady(p)) {
    const r1 = mk("li");
    const l1 = mk("span", "", "Harga barang ");
    l1.appendChild(mk("em", "promo-yuan"));
    r1.append(l1, mk("b", "promo-barang", "…"));
    const r2 = mk("li");
    r2.append(mk("span", "", "+ Biaya pengiriman"), mk("b", "promo-ongkir"));
    const r3 = mk("li", "promo-total-row");
    r3.append(mk("span", "", "Total"), mk("strong", "promo-total", "Menghitung…"));
    price.append(r1, r2, r3);
  } else {
    const r = mk("li", "promo-total-row");
    r.append(mk("span", "", "Harga"), mk("strong", "promo-total promo-soon", "Segera diumumkan"));
    price.appendChild(r);
  }
  body.appendChild(price);

  const note = mk(
    "p",
    "promo-note",
    promoReady(p) ? p.note || PROMO_DEFAULT_NOTE : "Harga dan detail pengiriman segera kami umumkan. Pantau terus!"
  );
  note.dataset.defaultText = note.textContent;
  body.appendChild(note);

  const actions = mk("div", "promo-actions");
  const btn = mk("button", "btn btn-gold btn-small", promoReady(p) ? "Pesan Flash Sale Ini" : "Segera Hadir");
  btn.type = "button";
  btn.dataset.defaultText = btn.textContent;
  btn.disabled = !promoReady(p);
  btn.addEventListener("click", () => addPromoToCalculator(p.id));
  const link = mk("a", "promo-link", "Lihat kalkulator");
  link.href = "#kalkulator";
  actions.append(btn, link);
  body.appendChild(actions);

  card.appendChild(body);
  return card;
}

function renderPromoCards() {
  const host = document.getElementById("promo-list");
  if (!host) return;
  host.textContent = "";
  PROMOS.forEach((p) => host.appendChild(buildPromoCard(p)));
}

function promoCardEl(id) {
  return document.querySelector(`.promo-card[data-promo-id="${id}"]`);
}

/* Harga di kartu: harga barang (kurs) + pengiriman = total */
function renderPromoPrices() {
  PROMOS.forEach((p) => {
    const card = promoCardEl(p.id);
    if (!card || !promoReady(p)) return;
    card.querySelector(".promo-yuan").textContent = `¥${p.priceOrigin.toLocaleString("id-ID")} × kurs hari ini`;
    card.querySelector(".promo-ongkir").textContent = rupiah(p.shippingPerPcs);
    if (!(currentKurs.jual > 0)) {
      card.querySelector(".promo-barang").textContent = "…";
      card.querySelector(".promo-total").textContent = "Menghitung…";
      return;
    }
    const cat = CATEGORIES.find((c) => c.value === p.category);
    const r = calculate([
      { category: cat, priceOrigin: p.priceOrigin, qty: 1, weight: p.weight, promo: p.id },
    ]);
    card.querySelector(".promo-barang").textContent = rupiah(r.totalBarangJual);
    card.querySelector(".promo-total").textContent = rupiah(r.totalTagihan);
  });
}

/* Tombol "Pesan Flash Sale Ini": isi kalkulator dengan barangnya, lalu ke form */
function addPromoToCalculator(id) {
  const p = getPromo(id);
  if (!p || !promoReady(p) || promoSold[id]) return;
  const tbody = document.getElementById("items-tbody");
  const rows = [...tbody.children];
  if (!rows.some((tr) => tr.dataset.promo === id)) {
    // buang baris contoh/kosong, tapi jangan hapus barang yang sudah diisi pembeli
    rows.forEach((tr) => {
      const name = tr.querySelector(".f-name").value;
      const price = tr.querySelector(".f-price").value;
      if (!price || name === "Sweater rajut") tr.remove();
    });
    addItemRow({ name: p.name, price: p.priceOrigin, qty: 1, weight: p.weight });
    const tr = tbody.lastElementChild;
    tr.querySelector(".f-cat").value = p.category;
    tr.dataset.promo = id;
    // kunci data barang flash sale; jumlah dibatasi sesuai stok
    tr.querySelectorAll(".f-name, .f-price, .f-weight").forEach((el) => (el.readOnly = true));
    tr.querySelector(".f-cat").disabled = true;
    const qtyEl = tr.querySelector(".f-qty");
    qtyEl.max = p.stock;
    if (p.stock <= 1) qtyEl.readOnly = true;
  }
  runCalculation();
  document.getElementById("form-order").scrollIntoView({ behavior: "smooth" });
}

/* ---------------------------------------------------------------------
   STATUS SOLD OUT (per barang)
   Tiga lapis, yang mana pun true => sold out:
   1. soldOut: true di PROMOS (manual)
   2. Status global dari Google Apps Script (action=promoStatus, via JSONP
      supaya bebas masalah CORS) — terisi otomatis begitu ada pesanan yang
      memuat barang itu. Perlu snippet di promo-soldout.gs.
   3. Penanda lokal di browser pembeli yang baru memesan (langsung sold out
      di perangkatnya, walau Apps Script belum diperbarui).
--------------------------------------------------------------------- */
const promoSold = {}; // id -> boolean

function readPromoLocalFlag(id) {
  try {
    return localStorage.getItem("zhd_promo_sold_" + id) === "1";
  } catch (_) {
    return false;
  }
}
function writePromoLocalFlag(id) {
  try {
    localStorage.setItem("zhd_promo_sold_" + id, "1");
  } catch (_) {}
}

/* Panggil Apps Script lewat JSONP (bebas masalah CORS).
   Mengembalikan objek JSON dari Apps Script, atau null kalau gagal/tak terjangkau. */
function jsonpRequest(params, timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (!SHEET_WEBHOOK_URL) return resolve(null);
    const cb = "zhdCb" + Date.now() + Math.floor(Math.random() * 100000);
    const s = document.createElement("script");
    const done = (val) => {
      clearTimeout(timer);
      delete window[cb];
      s.remove();
      resolve(val);
    };
    const timer = setTimeout(() => done(null), timeoutMs);
    window[cb] = (data) => done(data && typeof data === "object" ? data : null);
    s.onerror = () => done(null);
    const qs = new URLSearchParams({ ...params, callback: cb, t: String(Date.now()) });
    s.src = `${SHEET_WEBHOOK_URL}?${qs}`;
    document.head.appendChild(s);
  });
}

// Mengembalikan { id: true, ... } dari Apps Script, atau null kalau tak terjangkau
async function checkPromoRemote() {
  const data = await jsonpRequest({ action: "promoStatus" });
  return data && data.sold && typeof data.sold === "object" ? data.sold : null;
}

function showFormNotice(text) {
  const n = document.getElementById("min-order-note");
  if (!n) return;
  n.textContent = text;
  n.hidden = false;
  n.scrollIntoView({ behavior: "smooth", block: "center" });
}

function applyPromoState(id) {
  const card = promoCardEl(id);
  const p = getPromo(id);
  if (!card || !p) return;
  const sold = !!promoSold[id];
  const btn = card.querySelector(".btn");
  const badge = card.querySelector(".promo-badge");
  const note = card.querySelector(".promo-note");

  card.classList.toggle("is-soldout", sold);
  card.querySelector(".promo-stamp").hidden = !sold;
  badge.textContent = sold ? "Sold Out" : badge.dataset.defaultText;
  note.textContent = sold ? "Sudah terjual. Pantau jarkom berikutnya ya!" : note.dataset.defaultText;
  if (sold) {
    btn.disabled = true;
    btn.textContent = "Sudah Terjual";
  } else {
    btn.disabled = !promoReady(p);
    btn.textContent = btn.dataset.defaultText;
  }

  if (sold) {
    // keluarkan barang ini dari kalkulator kalau masih ada
    const rows = document.querySelectorAll(`#items-tbody tr[data-promo="${id}"]`);
    if (rows.length) {
      rows.forEach((tr) => tr.remove());
      if (!document.getElementById("items-tbody").children.length) addItemRow();
      runCalculation();
      showFormNotice(`Maaf, ${p.title} sudah sold out dan dikeluarkan dari daftar barangmu.`);
    }
  }
}

async function refreshPromoStatus() {
  const remote = await checkPromoRemote();
  PROMOS.forEach((p) => {
    const sold = !!p.soldOut || readPromoLocalFlag(p.id) || !!(remote && remote[p.id]);
    if (sold !== !!promoSold[p.id]) {
      promoSold[p.id] = sold;
      applyPromoState(p.id);
    }
  });
}

function initPromos() {
  renderPromoCards();
  PROMOS.forEach((p) => {
    promoSold[p.id] = !!p.soldOut || readPromoLocalFlag(p.id);
    applyPromoState(p.id);
  });
  renderPromoPrices();
  refreshPromoStatus();
  setInterval(refreshPromoStatus, 60000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") refreshPromoStatus();
  });
}

/* Catatan minimum order di bawah hasil kalkulator */
function updateMinOrderNote(totalYuan, forceShow) {
  const note = document.getElementById("min-order-note");
  if (!note) return false;
  const min = ADMIN_SETTINGS.minOrderYuan;
  const below = totalYuan < min;
  if (below && (totalYuan > 0 || forceShow)) {
    note.textContent =
      totalYuan > 0
        ? `Minimal order ¥${min} (nilai barang). Pesananmu baru ¥${totalYuan.toLocaleString("id-ID", { maximumFractionDigits: 2 })} — tambah barang lagi supaya bisa dikirim.`
        : `Isi daftar barang di kalkulator dulu. Minimal order ¥${min} (nilai barang).`;
    note.hidden = false;
  } else {
    note.hidden = true;
  }
  return below;
}

function runCalculation() {
  const items = readItems();
  const r = calculate(items);

  document.getElementById("res-total-tagihan").textContent = rupiah(r.totalTagihan);
  document.getElementById("res-barang").textContent = rupiah(r.totalBarangJual);
  document.getElementById("res-ongkir").textContent = rupiah(r.totalOngkirJual);
  const adaPromo = items.some((it) => it.promo && it.priceOrigin > 0);
  document.getElementById("res-ongkir-label").textContent =
    adaPromo
      ? "Ongkos kirim (termasuk paket promo)"
      : r.totalBerat > 0
      ? `Ongkos kirim (${r.totalBerat.toLocaleString("id-ID", { maximumFractionDigits: 2 })} kg × ${rupiah(ADMIN_SETTINGS.ongkirJualPerKg)})`
      : "Ongkos kirim";
  document.getElementById("res-pajak").textContent = rupiah(r.totalPajak);
  document.getElementById("res-fee").textContent = rupiah(r.totalFee);

  document.getElementById("res-berat").textContent =
    r.totalBerat.toLocaleString("id-ID", { maximumFractionDigits: 2 }) + " kg";
  document.getElementById("res-jenis").textContent = items.filter((it) => it.priceOrigin > 0).length;
  document.getElementById("res-kurs-used").textContent =
    currentKurs.jual > 0 ? kursFmt(currentKurs.jual) + " /¥" : "-";

  renderRateInfo();
  updateMinOrderNote(r.totalYuan, false);
  renderPromoPrices();
  updateOrderSummary(items, r);
  return { items, result: r };
}

function updateOrderSummary(items, r) {
  const list = document.getElementById("order-summary-list");
  const empty = document.getElementById("order-summary-empty");
  const hasRealItems = items.some((it) => it.priceOrigin > 0);

  if (!hasRealItems) {
    list.hidden = true;
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  list.hidden = false;
  list.innerHTML = "";

  items.forEach((it) => {
    if (it.priceOrigin <= 0) return;
    const li = document.createElement("li");
    li.innerHTML = `<span>${it.name} ×${it.qty}</span><span>¥ ${(it.priceOrigin * it.qty).toFixed(2)}</span>`;
    list.appendChild(li);
  });

  const totalLi = document.createElement("li");
  totalLi.innerHTML = `<span><strong>Estimasi total tagihan</strong></span><span><strong>${rupiah(r.totalTagihan)}</strong></span>`;
  list.appendChild(totalLi);
}

/* ---------------------------------------------------------------------
   AUTO KURS
   Mengambil kurs pasar acuan CNY→IDR dari API publik gratis
   (open.er-api.com, tanpa API key, update harian), lalu menambahkan
   margin tetap admin supaya mendekati kurs jual BCA. Nilainya TIDAK
   bisa diketik ulang oleh pembeli.
--------------------------------------------------------------------- */
const KURS_API_URL = "https://open.er-api.com/v6/latest/CNY";

/* Sumber kurs:
   1. Apps Script (action=kurs) — kurs pasar yang diperbarui jauh lebih sering
      (lihat apps-script-tambahan.gs). Kalau belum dipasang/gagal, dilewati.
   2. open.er-api.com — cadangan; HANYA diperbarui sekali sehari.
   Keduanya diminta bersamaan: kurs cadangan langsung tampil supaya halaman
   tidak menunggu, lalu diganti kurs dari Apps Script begitu tiba. */
function fmtJam(ms) {
  return new Date(ms).toLocaleString("id-ID", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
  });
}

async function ambilKursErApi() {
  // cache: "no-store" => selalu minta data baru ke server, bukan salinan di browser
  const res = await fetch(KURS_API_URL, { cache: "no-store" });
  if (!res.ok) throw new Error("Respon server tidak valid (" + res.status + ")");
  const data = await res.json();
  const rate = data?.rates?.IDR;
  if (!rate || typeof rate !== "number") throw new Error("Data kurs IDR tidak ditemukan");
  const srcUnix = Number(data.time_last_update_unix);
  return {
    rate,
    sourceName: "open.er-api.com",
    sourceTime: srcUnix ? srcUnix * 1000 : null,
    daily: true,
  };
}

async function ambilKursAppsScript() {
  const data = await jsonpRequest({ action: "kurs" }, 3500);
  if (!data || data.ok !== true) return null;
  const rate = Number(data.rate);
  // pagar waras: kurs CNY→IDR yang masuk akal
  if (!(rate > 1500 && rate < 5000)) return null;
  return {
    rate,
    sourceName: data.source || "Apps Script",
    sourceTime: Number(data.ts) || null,
    daily: false,
  };
}

async function refreshKursOtomatis() {
  const btn = document.getElementById("btn-refresh-kurs");
  const status = document.getElementById("kurs-status");

  btn.disabled = true;
  btn.innerHTML = '<span class="btn-refresh-spin">↻</span> Mengambil kurs...';
  status.className = "kurs-status";
  status.textContent = "Menghubungi sumber kurs...";

  let applied = null; // "script" | "er" — sumber yang sedang dipakai
  const apply = (k, kind) => {
    const prevRate = currentKurs.modal;
    const unchanged = applied === null && prevRate > 0 && Math.abs(prevRate - k.rate) < 0.005;
    currentKurs.modal = k.rate;
    currentKurs.jual = k.rate + ADMIN_SETTINGS.kursMarginPerYuan;
    currentKurs.lastUpdated = new Date();
    applied = kind;

    status.className = "kurs-status is-ok";
    status.textContent =
      `Kurs pasar ${kursFmt(k.rate)} + margin Rp${ADMIN_SETTINGS.kursMarginPerYuan}` +
      ` · sumber: ${k.sourceName}` +
      (k.sourceTime ? ` per ${fmtJam(k.sourceTime)}` : "") +
      (unchanged ? " · belum ada pembaruan dari sumber" : "") +
      (k.daily ? " (sumber ini memperbarui kurs sekali sehari)" : "");
    runCalculation();
  };

  const pEr = ambilKursErApi()
    .then((k) => {
      if (applied !== "script") apply(k, "er"); // jangan menimpa kurs dari Apps Script
    })
    .catch(() => {});
  const pScript = ambilKursAppsScript()
    .then((k) => {
      if (k) apply(k, "script");
    })
    .catch(() => {});

  await Promise.all([pEr, pScript]);

  if (!applied) {
    status.className = "kurs-status is-error";
    status.textContent =
      currentKurs.jual > 0
        ? "Gagal menyegarkan kurs — memakai kurs terakhir yang berhasil diambil."
        : "Gagal mengambil kurs otomatis. Coba lagi sebentar lagi, atau hubungi admin.";
  }
  btn.disabled = false;
  btn.innerHTML = "↻ Segarkan Kurs";
}

// Perbarui otomatis tiap 30 menit, dan saat tab dibuka kembali setelah lama ditinggal,
// supaya halaman yang dibiarkan terbuka tidak memakai kurs kemarin.
const KURS_AUTO_REFRESH_MS = 30 * 60 * 1000;
function startKursAutoRefresh() {
  setInterval(refreshKursOtomatis, KURS_AUTO_REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (
      document.visibilityState === "visible" &&
      (!currentKurs.lastUpdated || Date.now() - currentKurs.lastUpdated.getTime() > KURS_AUTO_REFRESH_MS)
    ) {
      refreshKursOtomatis();
    }
  });
}

/* ---------------------------------------------------------------------
   KODE PESANAN
   Dipakai sebagai referensi berita transfer, supaya mudah dicocokkan
   dengan baris di spreadsheet.
--------------------------------------------------------------------- */
function generateOrderCode() {
  const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, ""); // YYMMDD
  const randPart = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `ZHD-${datePart}-${randPart}`;
}

/* ---------------------------------------------------------------------
   CATAT PESANAN KE GOOGLE SHEETS
   Dikirim lewat form tersembunyi yang menyasar iframe tersembunyi
   (bukan fetch). Cara ini menghindari masalah CORS yang sering muncul
   dengan Google Apps Script Web App, karena submit <form> ke iframe
   tidak tunduk pada aturan CORS seperti fetch/XHR — permintaannya
   pasti terkirim ke server selama URL & deployment-nya benar.

   Kalau data tetap tidak masuk ke sheet, itu HAMPIR SELALU berarti
   masalah di sisi Apps Script, bukan di kode ini. Cek README.md bagian
   "Debug: data tidak masuk ke spreadsheet" untuk langkah-langkahnya.
--------------------------------------------------------------------- */
function submitOrderToSheet(payload) {
  if (!SHEET_WEBHOOK_URL) {
    console.warn("SHEET_WEBHOOK_URL belum diisi — pesanan tidak dicatat ke spreadsheet.");
    return;
  }
  const form = document.createElement("form");
  form.method = "POST";
  form.action = SHEET_WEBHOOK_URL;
  form.target = "zhd-hidden-frame";
  form.style.display = "none";

  const input = document.createElement("input");
  input.type = "hidden";
  input.name = "payload";
  input.value = JSON.stringify(payload);
  form.appendChild(input);

  document.body.appendChild(form);
  form.submit();
  setTimeout(() => form.remove(), 3000);
}

/* ---------------------------------------------------------------------
   ORDER FORM SUBMIT → CATAT KE SHEET + TAMPILKAN INFO TRANSFER BCA
--------------------------------------------------------------------- */
async function handleOrderSubmit(e) {
  e.preventDefault();

  const nama = document.getElementById("ord-nama").value.trim();
  const wa = document.getElementById("ord-wa").value.trim();
  const alamat = document.getElementById("ord-alamat").value.trim();
  const link = document.getElementById("ord-link").value.trim();
  const catatan = document.getElementById("ord-catatan").value.trim();

  const { items, result } = runCalculation();

  // Promo terbatas: cek status terbaru tepat sebelum pesanan dikirim
  const promoIds = [
    ...new Set(items.filter((it) => it.promo && it.priceOrigin > 0).map((it) => it.promo)),
  ];
  if (promoIds.length) {
    await refreshPromoStatus();
    const gone = promoIds.filter((id) => promoSold[id]);
    if (gone.length) {
      showFormNotice(
        `Maaf, ${gone.map((id) => getPromo(id).title).join(", ")} baru saja sold out, jadi pesanan itu tidak bisa dikirim.`
      );
      return;
    }
  }

  // Minimum order: blokir pengiriman kalau nilai barang di bawah batas
  if (updateMinOrderNote(result.totalYuan, true)) {
    document.getElementById("min-order-note").scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }
  const realItems = items.filter((it) => it.priceOrigin > 0);
  const orderCode = generateOrderCode();

  submitOrderToSheet({
    orderCode,
    timestamp: new Date().toISOString(),
    nama,
    whatsapp: wa,
    alamat,
    linkProduk: link,
    catatan,
    items: realItems.map((it) => ({
      nama: it.name,
      kategori: it.category.label,
      hargaAsal: it.priceOrigin,
      qty: it.qty,
      beratPcs: it.weight,
      promo: !!it.promo,
      promoId: it.promo || null,
    })),
    kursJualDipakai: currentKurs.jual,
    totalBarang: Math.round(result.totalBarangJual),
    totalOngkir: Math.round(result.totalOngkirJual),
    totalPajak: Math.round(result.totalPajak),
    totalFee: Math.round(result.totalFee),
    totalTagihan: Math.round(result.totalTagihan),
    totalModalAdmin: Math.round(result.totalModal),
    estimasiUntungAdmin: Math.round(result.totalUntung),
  });

  showPaymentConfirmation(orderCode, result.totalTagihan);

  // Pesanan promo masuk => promo langsung sold out (di perangkat ini seketika,
  // di perangkat lain begitu Apps Script mencatatnya)
  promoIds.forEach((id) => {
    writePromoLocalFlag(id);
    promoSold[id] = true;
    applyPromoState(id);
  });
}

function showPaymentConfirmation(orderCode, totalTagihan) {
  document.getElementById("order-form").hidden = true;

  // Kode pesanan muncul di dua tempat pada modal (header & langkah transfer)
  document.getElementById("payment-order-code").textContent = orderCode;
  document.getElementById("payment-order-code-2").textContent = orderCode;

  document.getElementById("payment-amount").textContent = rupiah(totalTagihan);

  // Rekening BCA
  document.getElementById("payment-bca-number").textContent = BCA_ACCOUNT_NUMBER;
  document.getElementById("payment-bca-name").textContent = BCA_ACCOUNT_NAME;

  // Rekening Bank Jago
  document.getElementById("payment-jago-number").textContent = JAGO_ACCOUNT_NUMBER;
  document.getElementById("payment-jago-name").textContent = JAGO_ACCOUNT_NAME;

  openPaymentModal();
}

function openPaymentModal() {
  const overlay = document.getElementById("payment-modal-overlay");
  overlay.hidden = false;
  document.body.classList.add("modal-open");
  // fokuskan tombol tutup untuk aksesibilitas
  const closeBtn = document.getElementById("payment-modal-close");
  if (closeBtn) closeBtn.focus();
}

function closePaymentModal() {
  document.getElementById("payment-modal-overlay").hidden = true;
  document.body.classList.remove("modal-open");
}

/* ---------------------------------------------------------------------
   INIT
--------------------------------------------------------------------- */
document.addEventListener("DOMContentLoaded", () => {
  addItemRow({ name: "Sweater rajut", price: 79, qty: 2, weight: 0.35 });

  document.getElementById("btn-add-item").addEventListener("click", () => {
    addItemRow();
    runCalculation();
  });

  document.getElementById("btn-refresh-kurs").addEventListener("click", refreshKursOtomatis);
  initPromos();

  document.getElementById("order-form").addEventListener("submit", handleOrderSubmit);

  function resetOrderForm() {
    document.getElementById("order-form").reset();
    document.getElementById("order-form").hidden = false;
    closePaymentModal();
    runCalculation();
  }

  document.getElementById("btn-order-again").addEventListener("click", resetOrderForm);

  // Tutup modal pembayaran: tombol ×, klik area gelap di luar kartu, atau tombol Escape
  document.getElementById("payment-modal-close").addEventListener("click", resetOrderForm);

  document.getElementById("payment-modal-overlay").addEventListener("click", (e) => {
    if (e.target.id === "payment-modal-overlay") {
      resetOrderForm();
    }
  });

  document.addEventListener("keydown", (e) => {
    const overlay = document.getElementById("payment-modal-overlay");
    if (e.key === "Escape" && !overlay.hidden) {
      resetOrderForm();
    }
  });

  document.getElementById("footer-year").textContent = new Date().getFullYear();

  // Tombol "Salin" di sebelah nomor rekening pada popup pembayaran
  document.querySelectorAll(".btn-copy").forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-copy-target");
      const targetEl = document.getElementById(targetId);
      if (!targetEl) return;
      const text = targetEl.textContent.trim();

      const markCopied = () => {
        const originalLabel = btn.textContent;
        btn.textContent = "Tersalin";
        btn.classList.add("is-copied");
        setTimeout(() => {
          btn.textContent = originalLabel;
          btn.classList.remove("is-copied");
        }, 1500);
      };

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(markCopied).catch(() => {
          console.warn("Gagal menyalin nomor rekening.");
        });
      } else {
        // fallback untuk browser lama
        const tempInput = document.createElement("textarea");
        tempInput.value = text;
        document.body.appendChild(tempInput);
        tempInput.select();
        document.execCommand("copy");
        tempInput.remove();
        markCopied();
      }
    });
  });

  renderRateInfo();
  refreshKursOtomatis(); // ambil kurs begitu halaman dibuka
  startKursAutoRefresh();
});
