/**
 * e2e.js — ทดสอบหน้าเว็บจริงด้วย Chromium  (ต้องรัน tests/restart.sh ก่อน)
 * เน้นกลุ่ม B: ปุ่มเบิก/คืน/ปรับยอด/จำหน่าย · รายละเอียด+ประวัติ · ยกเลิกรายการ · รายการตัวเลือก
 */
'use strict';
let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require('/opt/npm-tools/node_modules/playwright')); }
const fs = require('fs');
const path = require('path');

const PORT = Number(process.argv[2] || 8799);
const BASE = `http://localhost:${PORT}/`;
const SHOTS = path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const SESS = JSON.parse(fs.readFileSync(path.join(__dirname, 'session.json'), 'utf8'));
const FIX_CAB  = path.join(__dirname, 'fixtures', 'cabinet.jpg');   // แนวตั้ง 1100x1400
const FIX_ROOM = path.join(__dirname, 'fixtures', 'room.jpg');      // แนวนอน 1400x950

let pass = 0, fail = 0;
const errors = [];
const ok = (c, n, x) => { if (c) pass++; else { fail++; console.log('  ❌ ' + n + (x ? ' → ' + x : '')); } };
const sec = t => console.log('\n▸ ' + t);

async function openAs(browser, who, opts) {
  const ctx = await browser.newContext(Object.assign(
    { viewport: { width: 1360, height: 900 }, locale: 'th-TH' }, opts || {}));
  const page = await ctx.newPage();
  page.on('console', m => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
  page.on('pageerror', e => errors.push('[pageerror] ' + e.message));
  page.on('requestfailed', r => {
    if (!/fonts\.(googleapis|gstatic)|accounts\.google\.com|gsi\/client/.test(r.url())) {
      errors.push('[requestfailed] ' + r.url());
    }
  });
  // ข้าม Google Sign-In: ใส่ session ที่ถูกต้องลง localStorage โดยตรง
  // (authVerify_ ฝั่งเซิร์ฟเวอร์ยังตรวจลายเซ็นและสิทธิ์จริงทุกคำขอ)
  await ctx.addInitScript(s => {
    try {
      localStorage.setItem('hbt.session', s.session);
      localStorage.setItem('hbt.user', JSON.stringify(s.user));
    } catch (e) { /* ไม่เป็นไร */ }
  }, SESS[who]);
  await page.goto(BASE);
  await page.waitForSelector('#tbody tr', { timeout: 20000 });
  return page;
}

/** ปิดหน้าต่างย่อยที่ยังเปิดค้างให้หมด (dialog แบบ modal บังการคลิกนอกกรอบ) */
async function closeDialogs(page) {
  for (let i = 0; i < 5; i++) {
    if (await page.locator('dialog[open]').count() === 0) return;
    await page.locator('dialog[open] .modal-x').last().click({ force: true }).catch(() => {});
    await page.waitForTimeout(150);
  }
}

/** เปิดหน้าต่างเลือกไฟล์แล้วป้อนไฟล์ให้ (ดักที่ตัวเบราว์เซอร์ เพราะ input ถูกสร้างสด ๆ) */
async function choose(page, trigger, files) {
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), trigger()]);
  await fc.setFiles(files);
}

/** เรียกหลังบ้านตรง ๆ เพื่อตรวจผลที่หน้าเว็บมองไม่เห็น เช่น ขนาดรูปที่เก็บจริง */
async function apiCall(action, payload, session) {
  const res = await fetch(BASE + 'exec', {
    method: 'POST', headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ action, payload: payload || {}, session: session || null })
  });
  const j = await res.json();
  if (!j.ok) throw new Error(action + ': ' + j.error.code + ' ' + j.error.message);
  return j.data;
}

/** ที่เก็บทั้งหมดจาก snapshot ของจริง เป็น object ต่อแถว */
async function placesApi() {
  const snap = await apiCall('snapshot', {}, SESS.admin.session);
  const f = snap.places.fields;
  return snap.places.rows.map(r => Object.fromEntries(f.map((k, i) => [k, r[i]])));
}

/** ลากบนรูปที่เก็บ ตามสัดส่วนของรูป (0–1) — เลื่อนจอให้เห็นทั้งรูปและแถบคำสั่งก่อน */
async function dragOn(page, fx0, fy0, fx1, fy1) {
  await page.evaluate(() => { const b = document.getElementById('zbar') || document.getElementById('stage'); b.scrollIntoView({ block: 'end' }); });
  const b = await page.locator('#stage').boundingBox();
  await page.mouse.move(b.x + b.width * fx0, b.y + b.height * fy0); await page.mouse.down();
  await page.mouse.move(b.x + b.width * fx1, b.y + b.height * fy1, { steps: 6 });
  await page.mouse.up();
}

/** รูปทั้งหมดของเจ้าของรายการหนึ่ง จาก snapshot ของจริง */
async function photosOfApi(ownerType, ownerId) {
  const snap = await apiCall('snapshot', {}, SESS.admin.session);
  const f = snap.photos.fields;
  return snap.photos.rows
    .filter(r => r[f.indexOf('OwnerType')] === ownerType && String(r[f.indexOf('OwnerID')]) === String(ownerId))
    .map(r => ({
      id: r[f.indexOf('PhotoID')], w: r[f.indexOf('Width')], h: r[f.indexOf('Height')],
      sort: r[f.indexOf('Sort')]
    }))
    .sort((a, b) => a.sort - b.sort);
}

/** เลือกที่เก็บตัวแรกในฟอร์มรับเข้า (ที่เก็บต้องเลือกจากแผนผังเท่านั้น) */
async function pickPlace(page) {
  const sel = '#it-form [name=placeId]';
  const v = await page.$eval(sel, s => [...s.options].map(o => o.value).filter(Boolean)[0]);
  await page.selectOption(sel, v);
  return v;
}

const firstBalance = page =>
  page.$eval('#tbody tr:first-child .qty', el => Number(el.textContent.replace(/,/g, '')));

(async () => {
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH }
      : (fs.existsSync('/opt/pw-browsers/chromium') ? { executablePath: '/opt/pw-browsers/chromium' } : {}));

  // ═══════════════════════════════════════════════════════════════════════
  sec('หน้าคลังสารเคมีและวัสดุ (เจ้าหน้าที่)');
  const page = await openAs(browser, 'staff');

  // ชื่อระบบมาจาก config.js — ตัวจำลองตั้งชื่อ "ระบบคลังทดสอบ" ไว้ ถ้าเห็นค่าตั้งต้นแปลว่าเขียนชื่อตายไว้
  ok(await page.title() === 'ระบบคลังทดสอบ', 'แท็บเบราว์เซอร์ใช้ชื่อระบบจาก config.js', await page.title());
  ok((await page.textContent('.rail-mark')).includes('ระบบคลังทดสอบ'), 'แถบเมนูใช้ชื่อระบบจาก config.js');
  ok((await page.textContent('.rail-mark')).includes('คลังสารเคมีและวัสดุ (จำลอง)'), 'คำอธิบายใต้ชื่อระบบมาจาก config.js');
  ok(await page.textContent('.view-head h1') === 'คลังสารเคมีและวัสดุ', 'หัวหน้าคลังใช้คำใหม่',
     await page.textContent('.view-head h1'));
  ok(/คลังสารเคมีและวัสดุ/.test(await page.textContent('#rail-nav')), 'เมนูใช้คำว่า "คลังสารเคมีและวัสดุ"');
  ok(await page.getAttribute('#q', 'placeholder') === 'ค้นหาสารเคมีและวัสดุ…', 'ช่องค้นหาใช้คำใหม่');
  {
    const seen = await page.evaluate(() => document.body.innerText);
    ok(!/วัตถุดิบ|HBT Raw Material|เครื่องสำอาง|ชื่อ INCI/.test(seen), 'หน้าคลังไม่เหลือคำศัพท์จากระบบเดิม',
       (seen.match(/.{0,20}(วัตถุดิบ|HBT Raw Material|เครื่องสำอาง|ชื่อ INCI).{0,20}/) || [''])[0]);
  }
  const rowCount = await page.locator('#tbody tr').count();
  ok(rowCount > 0, 'ตารางมีข้อมูล', String(rowCount));
  ok(await page.locator('#rail-nav button').count() === 3, 'staff เห็นเมนู 3 ปุ่ม (แผนผัง + คลัง + ตัวเลือก)',
     String(await page.locator('#rail-nav button').count()));
  // ครุภัณฑ์ตั้งใจให้มีแค่ปุ่มปรับยอด (ดูหัวข้อ "ชนิดของ") — ตรวจ 3 ปุ่มเฉพาะแถวสารเคมี
  const chemRow = '#tbody tr:has(.kind-chem)';
  ok(await page.locator(chemRow).first().locator('.qa').count() === 3, 'แต่ละแถวสารเคมีมีปุ่มลัด 3 ปุ่ม',
     String(await page.locator(chemRow).first().locator('.qa').count()));
  await page.screenshot({ path: SHOTS + '/01-stock.png' });

  // ═══════════════════════════════════════════════════════════════════════
  sec('ปุ่มลัด: เบิกใช้');
  await page.fill('#q', 'glycerin');
  await page.waitForTimeout(300);
  const before = await firstBalance(page);
  ok(before > 20, 'เลือกล็อตที่มีของพอทดสอบ', String(before));

  await page.click('#tbody tr:first-child .qa[data-tx="ISSUE"]');
  await page.waitForSelector('#tx-form [name=qty]');
  ok(/เบิกใช้/.test(await page.textContent('.modal-head h2')), 'หัวข้อหน้าต่างถูกต้อง');
  await page.fill('#tx-form [name=qty]', '10');
  await page.fill('#tx-form [name=purpose]', 'ทดสอบระบบ');
  await page.click('#tx-ok');
  await page.waitForSelector('.toast.is-ok', { timeout: 15000 });
  await page.waitForFunction(b => {
    const el = document.querySelector('#tbody tr:first-child .qty');
    return el && Number(el.textContent.replace(/,/g, '')) === b - 10;
  }, before, { timeout: 15000 });
  ok(true, 'เบิก 10 แล้วยอดในตารางลดลงทันที');

  // ═══════════════════════════════════════════════════════════════════════
  sec('ปุ่มลัด: คืนของ และ ปรับยอด');
  const afterIssue = await firstBalance(page);
  await page.click('#tbody tr:first-child .qa[data-tx="RETURN"]');
  await page.waitForSelector('#tx-form [name=qty]');
  await page.fill('#tx-form [name=qty]', '4');
  await page.click('#tx-ok');
  await page.waitForSelector('.toast.is-ok');
  await page.waitForFunction(b => {
    const el = document.querySelector('#tbody tr:first-child .qty');
    return el && Number(el.textContent.replace(/,/g, '')) === b + 4;
  }, afterIssue, { timeout: 15000 });
  ok(true, 'คืน 4 แล้วยอดเพิ่มกลับ');

  await page.click('#tbody tr:first-child .qa[data-tx="ADJUST"]');
  await page.waitForSelector('#tx-form [name=counted]');
  const shown = await page.inputValue('#tx-form [name=counted]');
  ok(Number(shown) === afterIssue + 4, 'ช่องปรับยอดตั้งค่าเริ่มต้นเป็นยอดปัจจุบัน', shown);
  await page.fill('#tx-form [name=counted]', '77');
  await page.fill('#tx-form [name=notes]', 'นับสต็อกประจำเดือน');
  await page.click('#tx-ok');
  await page.waitForSelector('.toast.is-ok');
  await page.waitForFunction(() => {
    const el = document.querySelector('#tbody tr:first-child .qty');
    return el && Number(el.textContent.replace(/,/g, '')) === 77;
  }, null, { timeout: 15000 });
  ok(true, 'ปรับยอดเป็น 77 แล้วตารางแสดงตรงกัน (ระบบคำนวณส่วนต่างให้เอง)');

  // ═══════════════════════════════════════════════════════════════════════
  sec('รายละเอียดล็อตและประวัติ');
  await page.click('#tbody tr:first-child .name-btn');
  await page.waitForSelector('dialog .kv');
  ok(/77/.test(await page.textContent('dialog .kv')), 'รายละเอียดแสดงยอดคงเหลือล่าสุด');
  await page.screenshot({ path: SHOTS + '/02-detail.png' });

  await page.click('dialog [data-tab="hist"]');
  await page.waitForSelector('dialog .hist li');
  const n = await page.locator('dialog .hist li').count();
  ok(n >= 4, 'ประวัติแสดงรายการครบ (รับเข้า + เบิก + คืน + ปรับยอด)', String(n));
  const histText = await page.textContent('dialog .hist');
  ok(/เบิกใช้/.test(histText) && /คืน/.test(histText) && /ปรับยอด/.test(histText),
     'ประวัติแสดงชื่อชนิดรายการเป็นภาษาไทย');
  ok(/นับสต็อกประจำเดือน/.test(histText), 'ประวัติเก็บหมายเหตุที่กรอกไว้');
  ok(/ทดสอบระบบ/.test(histText), 'ประวัติเก็บวัตถุประสงค์การเบิก');
  await page.screenshot({ path: SHOTS + '/03-history.png' });

  // ═══════════════════════════════════════════════════════════════════════
  sec('ยกเลิกรายการที่ลงผิด');
  const cancels = await page.locator('dialog .hist [data-cancel]').count();
  ok(cancels > 0, 'มีปุ่มยกเลิกในรายการที่ยกเลิกได้', String(cancels));
  ok(await page.locator('dialog .hist .h-RECEIVE [data-cancel]').count() === 0,
     'รายการรับเข้าไม่มีปุ่มยกเลิก (ต้องใช้วิธีอื่น)');

  await page.click('dialog .hist [data-cancel] >> nth=0');
  await page.waitForSelector('#rb-in');
  await page.fill('#rb-in', 'ลงผิดล็อต');
  await page.click('#rb-ok');
  await page.waitForSelector('.toast.is-ok');
  await page.waitForSelector('dialog .hist li.cancelled', { timeout: 15000 });
  ok(true, 'ยกเลิกรายการแล้ว ประวัติขึ้นว่ายกเลิกแล้ว');
  ok(/ยกเลิกแล้ว/.test(await page.textContent('dialog .hist')), 'มีป้ายกำกับว่ายกเลิกแล้ว');

  // ═══════════════════════════════════════════════════════════════════════
  sec('จำหน่ายออก');
  await page.click('dialog [data-tab="info"]');
  await page.waitForTimeout(200);
  await page.click('dialog [data-act="DISPOSE"]');
  await page.waitForSelector('#tx-form [name=notes]');
  await page.fill('#tx-form [name=notes]', 'หมดอายุ');
  await page.click('#tx-ok');
  await page.waitForSelector('.toast.is-ok');
  await page.waitForFunction(
    () => /หมด/.test(document.querySelector('dialog .detail-tags')?.textContent || ''),
    null, { timeout: 15000 });
  ok(true, 'จำหน่ายออกแล้วสถานะเปลี่ยนเป็น "หมด"');
  await closeDialogs(page);

  // ═══════════════════════════════════════════════════════════════════════
  sec('หน้ารายการตัวเลือก');
  await page.click('#rail-nav [data-page="settings"]');
  await page.waitForSelector('.set-block');
  ok(await page.locator('.set-block').count() === 7, 'มีรายการตัวเลือก 7 ชนิด',
     String(await page.locator('.set-block').count()));

  const roomBlock = page.locator('[data-type="Room"]');
  const roomsBefore = await roomBlock.locator('.chip').count();
  await roomBlock.locator('.add-row input').fill('Room 999');
  await roomBlock.locator('.add-row button').click();
  await page.waitForSelector('.toast.is-ok');
  await page.waitForFunction(c => document.querySelectorAll('[data-type="Room"] .chip').length === c + 1,
                             roomsBefore, { timeout: 15000 });
  ok(true, 'เพิ่มห้องใหม่เข้ารายการได้');
  ok(/Room 999/.test(await roomBlock.textContent()), 'ค่าที่เพิ่มแสดงในรายการ');
  // หลังบ้านอนุญาตให้ลบได้เฉพาะ admin — staff จึงต้องไม่เห็นปุ่มลบเลย
  ok(await roomBlock.locator('[data-rm]').count() === 0, 'staff ไม่เห็นปุ่มลบค่า (ตรงกับสิทธิ์ที่หลังบ้านกำหนด)');
  ok(/ต้องให้ผู้ดูแลระบบทำ/.test(await page.textContent('#main')), 'บอกผู้ใช้ว่าการลบต้องให้ผู้ดูแลระบบทำ');
  await page.screenshot({ path: SHOTS + '/04-settings.png' });

  await page.click('#rail-nav [data-page="stock"]');
  await page.waitForSelector('#tbody tr');
  ok((await page.locator('#f-place select option').count()) > 1, 'ตัวกรองที่เก็บยังทำงานปกติหลังแก้รายการตัวเลือก');

  // ═══════════════════════════════════════════════════════════════════════
  sec('เพิ่มสารใหม่เข้าคลัง');
  await page.fill('#q', '');                      // ล้างคำค้นเดิมก่อน
  await page.waitForFunction(() => document.querySelectorAll('.toast').length === 0, null, { timeout: 10000 });
  await page.click('#btn-add');
  await page.waitForSelector('#it-form [name=inci]');
  await page.fill('#it-form [name=inci]', 'Panthenol');
  await page.fill('#it-form [name=trade]', 'D-Panthenol 75%');
  await page.fill('#it-form [name=cas]', '81-13-0');
  await page.fill('#it-form [name=func]', 'Soothing');
  await page.fill('#it-form [name=unit]', 'mL');
  await page.fill('#it-form [name=qty]', '1000');
  ok(await page.locator('#it-form [name=room], #it-form [name=shelf]').count() === 0,
     'ฟอร์มรับเข้าไม่มีช่องพิมพ์ห้อง/ชั้นวางเองแล้ว');
  ok(await page.getAttribute('#it-form [name=placeId]', 'required') !== null, 'ช่องเลือกที่เก็บเป็นช่องบังคับ');
  ok(/ไปเพิ่มที่หน้าแผนผังก่อน/.test(await page.textContent('#it-form')),
     'บอกว่าถ้าไม่มีที่เก็บให้ไปเพิ่มที่หน้าแผนผังก่อน');
  await page.fill('#it-form [name=supplier]', 'ABC Chemical');
  await page.fill('#it-form [name=legacyCode]', '#2610/7001');
  await page.click('#it-ok');
  await page.waitForTimeout(300);
  ok(await page.locator('#it-form').count() === 1, 'ไม่เลือกที่เก็บแล้วบันทึกไม่ได้');
  const pickedPlace = await pickPlace(page);
  await page.click('#it-ok');
  await page.waitForSelector('.toast.is-ok', { timeout: 20000 });
  {
    const s = await apiCall('snapshot', {}, SESS.admin.session);
    const lf = s.lots.fields;
    const row = s.lots.rows.find(r => r[lf.indexOf('LegacyCode')] === '#2610/7001') || [];
    ok(row[lf.indexOf('PlaceID')] === pickedPlace, 'ล็อตใหม่ผูกกับที่เก็บที่เลือก (ขึ้นบนแผนผัง)',
       `${row[lf.indexOf('PlaceID')]} ≠ ${pickedPlace}`);
  }
  await page.fill('#q', 'panthenol');
  await page.waitForTimeout(400);
  ok(await page.locator('#tbody tr').count() === 1, 'เพิ่มสารใหม่แล้วค้นเจอ 1 รายการ',
     String(await page.locator('#tbody tr').count()));
  const newRow = await page.textContent('#tbody tr:first-child');
  ok(/1,000/.test(newRow), 'ยอดคงเหลือของล็อตใหม่เท่ากับจำนวนที่รับเข้า', newRow.replace(/\s+/g, ' ').slice(0, 120));
  ok(/#2610\/7001/.test(newRow), 'รหัสเดิมบนขวดถูกบันทึก');
  await page.screenshot({ path: SHOTS + '/07-added.png' });

  sec('เตือนเมื่อสารซ้ำ แล้วเสนอให้รับเข้าเป็นล็อตใหม่');
  await page.click('#btn-add');
  await page.waitForSelector('#it-form [name=inci]');
  await page.fill('#it-form [name=inci]', 'Panthenol');
  await page.waitForSelector('#sugg .sugg-item', { timeout: 10000 });
  ok(true, 'พิมพ์ชื่อซ้ำแล้วขึ้นรายการสารที่มีอยู่ให้เลือก');
  await page.screenshot({ path: SHOTS + '/08-duplicate-hint.png' });

  // ยืนยันว่าถ้าดันทุรังกดบันทึกทั้งที่ซ้ำ ระบบจะเตือนและเสนอปุ่มใช้สารเดิม
  await page.fill('#it-form [name=trade]', 'D-Panthenol 75%');
  await page.fill('#it-form [name=unit]', 'mL');
  await page.fill('#it-form [name=qty]', '500');
  const dupPlace = await pickPlace(page);
  await page.click('#it-ok');
  await page.waitForSelector('#it-dup', { timeout: 20000 });
  ok(/มีสารชื่อนี้อยู่แล้ว/.test(await page.textContent('#it-err')), 'หลังบ้านปฏิเสธสารซ้ำพร้อมบอกเหตุผล');
  await page.click('#it-dup');
  await page.waitForSelector('.modal-head h2:has-text("รับเข้าล็อตใหม่")', { timeout: 10000 });
  ok(await page.inputValue('#it-form [name=qty]') === '500', 'สลับเป็นโหมดรับเข้าล็อตใหม่โดยยังเก็บจำนวนที่กรอกไว้');
  ok(await page.inputValue('#it-form [name=placeId]') === dupPlace, 'ที่เก็บที่เลือกไว้ยังอยู่หลังสลับโหมด');
  await page.fill('#it-form [name=legacyCode]', '#2610/7002');
  await page.click('#it-ok');
  await page.waitForSelector('.toast.is-ok', { timeout: 20000 });
  await page.fill('#q', 'panthenol');
  await page.waitForTimeout(400);
  ok(await page.locator('#tbody tr').count() === 2, 'กลายเป็น 2 ล็อตของสารเดียวกัน (ไม่ได้สร้างสารซ้ำ)',
     String(await page.locator('#tbody tr').count()));

  sec('แก้ไขข้อมูลล็อต');
  await page.click('#tbody tr:first-child .name-btn');
  await page.waitForSelector('dialog .kv');
  await page.click('dialog [data-act="edit"]');
  await page.waitForSelector('#it-form [name=supplier]');
  ok(await page.locator('#it-form [name=qty]').count() === 0, 'โหมดแก้ไขไม่มีช่องจำนวนที่รับเข้า (ยอดมาจากบัญชี)');
  ok(await page.locator('#it-form [name=placeId], #it-form [name=room]').count() === 0,
     'โหมดแก้ไขเปลี่ยนที่เก็บในฟอร์มไม่ได้');
  ok(await page.locator('#it-form [data-move-lot]').count() === 1, 'โหมดแก้ไขมีปุ่ม "ย้ายที่เก็บ" แทน');
  await page.fill('#it-form [name=supplier]', 'Cold Supplier Co.');
  await page.click('#it-ok');
  await page.waitForSelector('.toast.is-ok', { timeout: 20000 });
  await page.waitForFunction(
    () => /Cold Supplier Co\./.test(document.querySelector('dialog .kv')?.textContent || ''),
    null, { timeout: 15000 });
  ok(true, 'แก้ข้อมูลล็อตแล้วรายละเอียดอัปเดตทันที');

  // ปุ่มย้ายที่เก็บในฟอร์มแก้ไข → ปิดฟอร์มแล้วเปิดหน้าต่างย้ายที่เก็บ
  await page.click('dialog [data-act="edit"]');
  await page.waitForSelector('#it-form [data-move-lot]');
  await page.click('#it-form [data-move-lot]');
  await page.waitForSelector('dialog #mv-to');
  await page.waitForSelector('#it-form', { state: 'detached', timeout: 5000 }).catch(() => {});
  ok(await page.locator('#it-form').count() === 0 && await page.locator('dialog #mv-to').count() === 1,
     'กด "ย้ายที่เก็บ" จากฟอร์มแก้ไขแล้วได้หน้าต่างย้ายที่เก็บ');
  await closeDialogs(page);

  // ═══════════════════════════════════════════════════════════════════════
  sec('ชนิดของ: ตัวกรอง ป้ายสี และปุ่มที่ครุภัณฑ์ใช้ไม่ได้');
  {
    const setKind = async k => {
      await page.selectOption('#f-kind', k);
      await page.waitForTimeout(250);
    };
    await page.fill('#q', '');
    await page.waitForFunction(() => document.querySelectorAll('.toast').length === 0, null, { timeout: 10000 });

    const kindOpts = await page.$$eval('#f-kind option', os => os.map(o => o.value));
    ok(JSON.stringify(kindOpts) === JSON.stringify(['', 'CHEMICAL', 'CONSUMABLE', 'EQUIPMENT']),
       'ตัวกรองชนิดของมีครบ 3 ชนิด + ทุกชนิด', JSON.stringify(kindOpts));

    await setKind('EQUIPMENT');
    ok(await page.locator('#tbody tr').count() === 1, 'กรองครุภัณฑ์แล้วเหลือ 1 ล็อต',
       String(await page.locator('#tbody tr').count()));
    ok(/บีกเกอร์/.test(await page.textContent('#tbody tr:first-child')), 'แถวที่เหลือคือบีกเกอร์');
    ok(await page.locator('#tbody tr:first-child .tag.kind-equip').count() === 1, 'แถวครุภัณฑ์มีป้ายสีครุภัณฑ์');
    ok(await page.locator('#tbody tr:first-child .qa[data-tx="ISSUE"]').count() === 0, 'ครุภัณฑ์ไม่มีปุ่มลัดเบิก');
    ok(await page.locator('#tbody tr:first-child .qa[data-tx="RETURN"]').count() === 0, 'ครุภัณฑ์ไม่มีปุ่มลัดคืน');
    ok(await page.locator('#tbody tr:first-child .qa[data-tx="ADJUST"]').count() === 1, 'ครุภัณฑ์ยังปรับยอดได้');
    ok(/pcs/.test(await page.textContent('#tbody tr:first-child')), 'หน่วยของครุภัณฑ์เป็น pcs');

    // ปรับยอดครุภัณฑ์: ช่องตัวเลขรับเฉพาะจำนวนเต็ม
    await page.click('#tbody tr:first-child .qa[data-tx="ADJUST"]');
    await page.waitForSelector('#tx-form [name=counted]');
    ok(await page.getAttribute('#tx-form [name=counted]', 'step') === '1', 'ช่องนับได้จริงของครุภัณฑ์รับทีละ 1');
    await page.fill('#tx-form [name=counted]', '4.5');
    ok(await page.evaluate(() => !document.querySelector('#tx-form').checkValidity()),
       'กรอก 4.5 ชิ้นแล้วฟอร์มไม่ยอมส่ง');
    await closeDialogs(page);

    // รายละเอียด: ซ่อนเบิก/คืน และบอกให้ใช้ย้ายที่เก็บแทน
    await page.click('#tbody tr:first-child .name-btn');
    await page.waitForSelector('dialog .kv');
    ok(await page.locator('dialog [data-act="ISSUE"]').count() === 0, 'รายละเอียดครุภัณฑ์ไม่มีปุ่มเบิกใช้');
    ok(await page.locator('dialog [data-act="RETURN"]').count() === 0, 'รายละเอียดครุภัณฑ์ไม่มีปุ่มคืน');
    ok(/ย้ายที่เก็บ/.test(await page.textContent('dialog #equip-note') || ''), 'ขึ้นข้อความให้ใช้ "ย้ายที่เก็บ" แทน');
    ok(await page.locator('dialog [data-act="move"]').count() === 1, 'ปุ่มย้ายที่เก็บยังอยู่');
    ok(await page.locator('dialog .detail-tags .kind-equip').count() === 1, 'รายละเอียดมีป้ายชนิดของ');
    await page.screenshot({ path: SHOTS + '/20-equipment-detail.png' });
    await closeDialogs(page);

    // หลังบ้านปฏิเสธด้วย แม้จะยิงคำขอตรงโดยไม่ผ่านหน้าเว็บ
    let blocked = '';
    try { await apiCall('txn.post', { lotId: SESS.equipLot, type: 'ISSUE', qty: 1 }, SESS.staff.session); }
    catch (e) { blocked = e.message; }
    ok(/EQUIPMENT_NO_ISSUE/.test(blocked), 'ยิง API เบิกครุภัณฑ์ตรง ๆ ก็ถูกปฏิเสธ', blocked || 'สำเร็จทั้งที่ไม่ควร');

    await setKind('CONSUMABLE');
    ok(await page.locator('#tbody tr').count() === 1, 'กรองวัสดุสิ้นเปลืองแล้วเหลือ 1 ล็อต');
    ok(/Whatman/.test(await page.textContent('#tbody tr:first-child')), 'วัสดุที่ไม่มีชื่อสาร แสดงชื่อการค้าแทน');
    ok(await page.locator('#tbody tr:first-child .tag.kind-cons').count() === 1, 'แถววัสดุมีป้ายสีวัสดุ');
    ok(await page.locator('#tbody tr:first-child .qa[data-tx="ISSUE"]').count() === 1, 'วัสดุสิ้นเปลืองยังเบิกได้');

    await setKind('CHEMICAL');
    const chemRows = await page.locator('#tbody tr').count();
    ok(chemRows > 1 && await page.locator('#tbody .kind-equip, #tbody .kind-cons').count() === 0,
       'กรองสารเคมีแล้วไม่มีวัสดุ/ครุภัณฑ์ปน', String(chemRows));
    ok(await page.locator('#tbody tr .kind-chem').count() === chemRows, 'ทุกแถวสารเคมีมีป้ายสีสารเคมี');

    await setKind('');
    await page.fill('#q', 'ครุภัณฑ์');
    await page.waitForTimeout(300);
    ok(await page.locator('#tbody tr').count() === 1, 'พิมพ์ "ครุภัณฑ์" ในช่องค้นหาแล้วเจอ');
    await page.fill('#q', '');
    await page.waitForTimeout(250);
  }

  sec('ชนิดของ: ฟอร์มรับเข้า');
  {
    await page.click('#btn-add');
    await page.waitForSelector('#it-form [name=kind]');
    ok(await page.inputValue('#it-form [name=kind]') === 'CHEMICAL', 'ฟอร์มเริ่มที่ชนิดสารเคมี');
    ok(await page.locator('#it-form [name=cas]').count() === 1, 'สารเคมีมีช่อง CAS');

    await page.fill('#it-form [name=cas]', '00-00-0');            // ค่าที่จะถูกซ่อนไปเมื่อเปลี่ยนชนิด
    await page.selectOption('#it-form [name=kind]', 'EQUIPMENT');
    await page.waitForSelector('#it-form [name=unit][readonly]');
    ok(await page.locator('#it-form [name=cas]').count() === 0, 'ครุภัณฑ์ไม่มีช่อง CAS');
    ok(await page.inputValue('#it-form [name=unit]') === 'pcs', 'ครุภัณฑ์หน่วยล็อกเป็น pcs');
    ok(await page.getAttribute('#it-form [name=qty]', 'step') === '1', 'จำนวนรับเข้าครุภัณฑ์รับทีละ 1');
    ok(await page.getAttribute('#it-form [name=inci]', 'required') === null, 'ครุภัณฑ์ไม่บังคับชื่อสาร');

    await page.fill('#it-form [name=inci]', 'ขวดวัดปริมาตร 100 mL');
    await page.fill('#it-form [name=qty]', '2.5');
    ok(await page.evaluate(() => !document.querySelector('#it-form').checkValidity()), 'รับเข้า 2.5 ชิ้นแล้วฟอร์มไม่ยอมส่ง');
    await page.fill('#it-form [name=qty]', '5');
    await pickPlace(page);
    await page.click('#it-ok');
    await page.waitForSelector('.toast.is-ok', { timeout: 20000 });
    await page.selectOption('#f-kind', 'EQUIPMENT');
    await page.waitForTimeout(300);
    ok(await page.locator('#tbody tr').count() === 2, 'ครุภัณฑ์ที่เพิ่มใหม่เข้าตัวกรองครุภัณฑ์',
       String(await page.locator('#tbody tr').count()));
    const snapK = await apiCall('snapshot', {}, SESS.admin.session);
    const mf = snapK.materials.fields;
    const added = snapK.materials.rows.filter(r => r[mf.indexOf('INCIName')] === 'ขวดวัดปริมาตร 100 mL')[0] || [];
    ok(added[mf.indexOf('ItemKind')] === 'EQUIPMENT' && added[mf.indexOf('Unit')] === 'pcs',
       'บันทึกเป็นครุภัณฑ์ หน่วย pcs', JSON.stringify(added));
    ok(added[mf.indexOf('CASNo')] === '', 'ค่า CAS ที่ซ่อนไปแล้วไม่ถูกส่งไปบันทึก', String(added[mf.indexOf('CASNo')]));

    // วัสดุสิ้นเปลืองที่ไม่กรอกชื่อเลย — ต้องบอกก่อนส่ง
    await page.click('#btn-add');
    await page.waitForSelector('#it-form [name=kind]');
    await page.selectOption('#it-form [name=kind]', 'CONSUMABLE');
    await page.waitForSelector('#it-form [name=inci]:not([required])');
    await page.fill('#it-form [name=qty]', '10');
    await pickPlace(page);
    await page.click('#it-ok');
    await page.waitForFunction(() => /อย่างน้อย 1 ช่อง/.test(document.querySelector('#it-err')?.textContent || ''),
                               null, { timeout: 5000 });
    ok(true, 'วัสดุที่ไม่มีชื่อเลยถูกเตือนก่อนส่ง พร้อมบอกว่าต้องกรอกอะไร');
    await closeDialogs(page);
    await page.selectOption('#f-kind', '');
    await page.waitForTimeout(250);
  }

  sec('แผนผังที่เก็บ');
  await page.click('#rail-nav [data-page="map"]');
  await page.waitForSelector('.room-card');
  ok(await page.locator('.room-card').count() === 1, 'หน้าแรกของแผนผังแสดงห้อง 1 ห้อง',
     String(await page.locator('.room-card').count()));
  await page.screenshot({ path: SHOTS + '/09-map-root.png' });

  await page.click('.room-card');
  await page.waitForSelector('.stage .zone');
  ok(await page.locator('.zone').count() === 3, 'หน้าห้องมีปุ่มตู้ 3 ปุ่มบนรูป',
     String(await page.locator('.zone').count()));
  ok(await page.locator('.stage-img').count() === 1, 'แสดงรูปห้องเป็นฉากหลัง');

  await page.click('.zone[title="ตู้เก็บสารไวไฟ"]');
  await page.waitForSelector('.u-item');
  ok((await page.locator('.u-item').count()) > 0, 'กดปุ่มตู้แล้วเห็นรายการของข้างใน',
     String(await page.locator('.u-item').count()));
  await page.screenshot({ path: SHOTS + '/10-map-room.png' });

  await page.click('.side-card [data-go]');
  await page.waitForSelector('.zone[title="ชั้น 1"]');
  ok(await page.locator('.zone').count() === 4, 'เข้าไปในตู้แล้วเห็นปุ่มชั้น 4 ชั้น',
     String(await page.locator('.zone').count()));
  await page.click('.zone[title="ชั้น 1"]');
  await page.waitForSelector('.u-item');
  const shelfLots = await page.locator('.u-item').count();
  ok(shelfLots === 5, 'ชั้น 1 มีของ 5 ล็อตตามที่ย้ายเข้าไป', String(shelfLots));
  await page.screenshot({ path: SHOTS + '/11-map-cabinet.png' });

  sec('ปุ่มลัดบนหน้าชั้น');
  ok(await page.locator('.u-item >> nth=0 >> .qa').count() === 3, 'แต่ละล็อตมีปุ่มลัด 3 ปุ่ม',
     String(await page.locator('.u-item >> nth=0 >> .qa').count()));
  const firstQty = await page.$eval('.u-item:first-child .u-qty', el => Number(el.textContent.replace(/[^\d.]/g, '')));
  await page.click('.u-item:first-child .qa[data-tx="ISSUE"]');
  await page.waitForSelector('#tx-form [name=qty]');
  await page.fill('#tx-form [name=qty]', '1');
  await page.click('#tx-ok');
  await page.waitForSelector('.toast.is-ok', { timeout: 20000 });
  await page.waitForFunction(b => {
    const el = document.querySelector('.u-item:first-child .u-qty');
    return el && Number(el.textContent.replace(/[^\d.]/g, '')) === b - 1;
  }, firstQty, { timeout: 20000 });
  ok(true, 'เบิกจากหน้าแผนผังแล้วยอดลดลงทันที');

  sec('ย้ายที่เก็บจากแผนผัง');
  await page.click('.u-item:first-child .qa[data-mv]');
  await page.waitForSelector('#mv-to');
  const opt4 = await page.locator('#mv-to option', { hasText: 'ชั้น 4' }).first().getAttribute('value');
  await page.selectOption('#mv-to', opt4);
  await page.click('#mv-ok');
  await page.waitForSelector('.toast.is-ok', { timeout: 20000 });
  await page.waitForFunction(n => document.querySelectorAll('.u-item').length === n - 1,
                             shelfLots, { timeout: 20000 });
  ok(true, 'ย้ายล็อตออกจากชั้น 1 แล้วรายการลดลง');
  await page.click('.zone[title="ชั้น 4"]');
  await page.waitForSelector('.u-item');
  ok((await page.locator('.u-item').count()) === 1, 'ล็อตไปโผล่ที่ชั้น 4 ตามที่ย้าย');

  sec('ประวัติบันทึกการย้ายที่ และยกเลิกไม่ได้');
  await page.click('.u-item:first-child .u-row');
  await page.waitForSelector('dialog .kv');
  ok(/ชั้น 4/.test(await page.textContent('dialog .kv')), 'รายละเอียดแสดงที่เก็บใหม่เป็นเส้นทางเต็ม');
  await page.click('dialog [data-tab="hist"]');
  await page.waitForSelector('dialog .hist li');
  const h = await page.textContent('dialog .hist');
  ok(/ย้ายที่เก็บ/.test(h), 'ประวัติมีรายการย้ายที่เก็บ');
  ok(/ชั้น 1/.test(h) && /ชั้น 4/.test(h), 'ประวัติบอกทั้งต้นทางและปลายทาง');
  ok(await page.locator('dialog .hist .h-MOVE [data-cancel]').count() === 0,
     'รายการย้ายที่ไม่มีปุ่มยกเลิก (ต้องย้ายกลับแทน)');
  await closeDialogs(page);

  sec('โหมดจัดวางปุ่ม — ลากสร้างปุ่มใหม่ทันที ไม่ต้องกรอกหน้าต่าง');
  const cabId = (await placesApi()).find(p => p.Name === 'ตู้เก็บสารไวไฟ').PlaceID;
  const saves = [];
  const onReq = r => { if (r.method() === 'POST' && /"place\.save"/.test(r.postData() || '')) saves.push(r.postData()); };
  page.on('request', onReq);
  const zoneSel = n => `.zone[title="${n}"]`;
  const leftOf = async n => parseFloat(await page.locator(zoneSel(n)).evaluate(e => e.style.left));
  const topOf  = async n => parseFloat(await page.locator(zoneSel(n)).evaluate(e => e.style.top));

  await page.click('[data-act="toggle-edit"]');
  await page.waitForSelector('.stage.editing');
  ok(await page.locator('#zbar').count() === 1, 'เข้าโหมดจัดวางแล้วมีแถบคำสั่ง');
  ok(await page.locator('#zbar [data-ed="save"]').isDisabled(), 'ยังไม่แก้อะไร ปุ่มบันทึกกดไม่ได้');
  await page.waitForTimeout(300);
  await dragOn(page, 0.2, 0.955, 0.45, 0.99);
  await page.waitForSelector(zoneSel('ชั้น 5'), { timeout: 5000 });
  ok(await page.locator('#pl-form').count() === 0, 'ลากแล้วไม่มีหน้าต่างให้กรอก');
  ok(await page.locator(zoneSel('ชั้น 5') + '.new.sel').count() === 1, 'ปุ่มใหม่ได้ชื่อถัดไป "ชั้น 5" และถูกเลือกไว้');
  ok(saves.length === 0, 'ยังไม่ส่งอะไรขึ้นเซิร์ฟเวอร์จนกว่าจะกดบันทึก', String(saves.length));
  ok(/1/.test(await page.textContent('#zbar [data-ed="save"]')), 'ปุ่มบันทึกบอกจำนวนที่รอบันทึก');
  await page.screenshot({ path: SHOTS + '/12-map-edit.png' });

  // ตั้งชื่อในแถบคำสั่ง
  await page.fill('#zb-name', 'ชั้นล่างสุด');
  await page.press('#zb-name', 'Enter');
  await page.waitForSelector(zoneSel('ชั้นล่างสุด'));
  ok(true, 'เปลี่ยนชื่อปุ่มจากแถบคำสั่งได้');

  // ย้ายปุ่ม (ในเครื่อง ไม่โหลดใหม่)
  const leftBefore = await leftOf('ชั้นล่างสุด');
  const zb = await page.locator(zoneSel('ชั้นล่างสุด')).boundingBox();
  await page.mouse.move(zb.x + zb.width / 2, zb.y + zb.height / 2); await page.mouse.down();
  await page.mouse.move(zb.x + zb.width / 2 + 60, zb.y + zb.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  ok(await leftOf('ชั้นล่างสุด') > leftBefore + 1, 'ลากย้ายปุ่มได้ทันที', `${leftBefore} → ${await leftOf('ชั้นล่างสุด')}`);

  // ปรับขนาดด้วยมุม
  const zb2 = await page.locator(zoneSel('ชั้นล่างสุด')).boundingBox();
  await page.mouse.move(zb2.x + zb2.width - 1, zb2.y + zb2.height - 1); await page.mouse.down();
  await page.mouse.move(zb2.x + zb2.width + 40, zb2.y + zb2.height, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  const w1 = (await page.locator(zoneSel('ชั้นล่างสุด')).boundingBox()).width;
  ok(w1 > zb2.width + 20, 'ลากมุมปรับขนาดปุ่มได้', `${zb2.width} → ${w1}`);

  // ย้อนกลับ
  await page.click('#zbar [data-ed="undo"]');
  await page.waitForTimeout(100);
  const w2 = (await page.locator(zoneSel('ชั้นล่างสุด')).boundingBox()).width;
  ok(Math.abs(w2 - zb2.width) < 2, 'กด "ย้อนกลับ" แล้วขนาดกลับเป็นเหมือนก่อนลาก', `${zb2.width} / ${w2}`);

  // ปุ่มลูกศร
  const l0 = await leftOf('ชั้นล่างสุด');
  await page.click('#zbar [data-nudge="right"]');
  await page.click('#zbar [data-nudge="right"]');
  ok(Math.abs(await leftOf('ชั้นล่างสุด') - (l0 + 1)) < 0.01, 'ปุ่มลูกศรขยับทีละ 0.5% ของรูป', `${l0} → ${await leftOf('ชั้นล่างสุด')}`);
  await page.click('#zbar [data-size="h+"]');
  await page.click('#zbar .zb-more summary');
  await page.click('#zbar [data-color="#99202f"]');
  ok(/#99202f/.test(await page.locator(zoneSel('ชั้นล่างสุด')).getAttribute('style')), 'เลือกสีปุ่มจากแถบคำสั่งได้');
  ok(saves.length === 0, 'แก้ไปหลายอย่างแล้ว ยังไม่มีคำขอขึ้นเซิร์ฟเวอร์สักครั้ง', String(saves.length));
  const finalZone = await page.locator(zoneSel('ชั้นล่างสุด')).evaluate(e =>
    ['left', 'top', 'width', 'height'].map(k => parseFloat(e.style[k]) / 100));

  // บันทึกครั้งเดียว
  await page.click('#zbar [data-ed="save"]');
  await page.waitForFunction(() => /บันทึกแล้ว/.test(document.querySelector('#zbar [data-ed="save"]')?.textContent || ''),
                             null, { timeout: 20000 });
  ok(saves.length === 1, 'กดบันทึกแล้วส่งคำขอเดียว (สร้างปุ่มใหม่ 1 ปุ่ม)', String(saves.length));
  {
    const pl = (await placesApi()).find(p => p.Name === 'ชั้นล่างสุด' && p.ParentID === cabId);
    ok(!!pl, 'ที่เก็บ "ชั้นล่างสุด" ถูกสร้างในตู้จริง');
    ok(pl && pl.Kind === 'SHELF', 'ระดับเป็น "ชั้น" อัตโนมัติ', pl && pl.Kind);
    ok(pl && pl.Color === '#99202f', 'สีที่เลือกถูกบันทึก', pl && pl.Color);
    ok(pl && [pl.X, pl.Y, pl.W, pl.H].every((v, i) => Math.abs(Number(v) - finalZone[i]) < 0.0005),
       'ตำแหน่งที่บันทึกตรงกับที่เห็นบนจอ (หลังย้าย ย้อนกลับ ขยับ และขยาย)', JSON.stringify([pl && [pl.X, pl.Y, pl.W, pl.H], finalZone]));
  }
  ok(await page.locator('.stage.editing').count() === 1, 'บันทึกแล้วยังอยู่ในโหมดจัดวางต่อได้');
  ok(await page.locator(zoneSel('ชั้นล่างสุด') + '.new').count() === 0, 'ปุ่มที่บันทึกแล้วไม่ถูกทำเครื่องหมายว่า "ใหม่"');

  sec('ยกเลิกที่แก้ทั้งหมด');
  {
    const t0 = await topOf('ชั้น 1');
    await page.click(zoneSel('ชั้น 1'));
    await page.click('#zbar [data-nudge="down"]');
    await page.click('#zbar [data-nudge="down"]');
    ok(await topOf('ชั้น 1') > t0, 'ขยับชั้น 1 ลง');
    await page.click('#zbar [data-ed="revert"]');
    await page.click('dialog[open] #cf-ok');
    await page.waitForTimeout(150);
    ok(Math.abs(await topOf('ชั้น 1') - t0) < 0.001, 'ยกเลิกที่แก้แล้วกลับตำแหน่งเดิม');
    ok(await page.locator('#zbar [data-ed="save"]').isDisabled(), 'ไม่มีอะไรรอบันทึกแล้ว');
  }

  sec('ออกจากหน้าระหว่างยังไม่บันทึก → ถามก่อน');
  {
    await page.click(zoneSel('ชั้น 1'));
    await page.click('#zbar [data-nudge="left"]');
    const tShifted = await leftOf('ชั้น 1');
    await page.click('#rail-nav [data-page="stock"]');
    await page.waitForSelector('dialog[open] #cf-ok');
    ok(/ยังไม่ได้บันทึก/.test(await page.textContent('dialog[open]')), 'เปลี่ยนหน้าแล้วมีหน้าต่างเตือนงานค้าง');
    await page.locator('dialog[open] [data-close]').last().click();
    await page.waitForTimeout(200);
    ok(await page.locator('.stage.editing').count() === 1 && Math.abs(await leftOf('ชั้น 1') - tShifted) < 0.001,
       'กด "กลับไปบันทึก" แล้วยังอยู่ที่เดิม งานไม่หาย');
    await page.click('.crumbs [data-go=""]');
    await page.waitForSelector('dialog[open] #cf-ok');
    await page.locator('dialog[open] [data-close]').last().click();
    await page.waitForTimeout(150);
    ok(await page.locator('.stage.editing').count() === 1, 'กดลิงก์ "แผนผัง" ด้านบนก็ถามก่อนเช่นกัน');

    saves.length = 0;
    await page.click('[data-act="toggle-edit"]');
    await page.waitForSelector('.stage:not(.editing)', { timeout: 20000 });
    ok(saves.length === 1, 'กด "บันทึกและเสร็จสิ้น" แล้วบันทึกให้ก่อนออก', String(saves.length));
    const p1 = (await placesApi()).find(p => p.Name === 'ชั้น 1' && p.ParentID === cabId);
    ok(Math.abs(Number(p1.X) * 100 - tShifted) < 0.01, 'ตำแหน่งชั้น 1 ที่ขยับไว้ถูกบันทึก', `${p1.X} / ${tShifted}`);
  }

  sec('แบ่งชั้นอัตโนมัติ');
  {
    await page.click('[data-act="toggle-edit"]');
    await page.waitForSelector('.stage.editing');
    await page.click('#zbar [data-ed="split"]');
    await page.waitForSelector('#sp-form');
    ok(await page.inputValue('#sp-prefix') === 'ชั้น', 'ในตู้ ชื่อขึ้นต้นตั้งต้นเป็น "ชั้น"');
    ok(await page.inputValue('#sp-start') === '5', 'เลขเริ่มต่อจากชั้นที่มีอยู่ (ชั้น 1–4 → 5)', await page.inputValue('#sp-start'));

    await page.fill('#sp-start', '1');
    await page.waitForTimeout(100);
    ok(/อยู่บนรูปแล้ว/.test(await page.textContent('#sp-err')) && await page.locator('#sp-ok').isDisabled(),
       'เลขเริ่มที่ชนกับชั้นที่มีปุ่มแล้ว → เตือนและกดต่อไม่ได้');

    await page.fill('#sp-prefix', 'ถาด');
    await page.fill('#sp-start', '1');
    await page.fill('#sp-rows', '3');
    await page.click('#sp-form [data-step="cols:1"]');
    await page.check('#sp-form [name=order][value=bottom]');
    await page.waitForTimeout(100);
    ok(await page.locator('#sp-prev .sp-grid span').count() === 6, 'ตัวอย่างแสดง 3 ชั้น × 2 ช่อง = 6 ปุ่ม');
    ok((await page.textContent('#sp-prev .sp-grid span:first-child')) === 'ถาด 3 ช่อง 1',
       'นับจากชั้นล่างสุด → ช่องซ้ายบนคือ "ถาด 3 ช่อง 1"', await page.textContent('#sp-prev .sp-grid span:first-child'));
    await page.click('#sp-whole');
    await page.waitForSelector(zoneSel('ถาด 1 ช่อง 2'));
    ok(await page.locator('.zone.new').count() === 6, 'กด "ใช้ทั้งรูป" แล้วได้ 6 ปุ่มทันที', String(await page.locator('.zone.new').count()));
    ok(await topOf('ถาด 3 ช่อง 1') < await topOf('ถาด 1 ช่อง 1'), 'ถาด 1 อยู่ล่างสุดตามที่เลือก');
    ok(await leftOf('ถาด 2 ช่อง 1') < await leftOf('ถาด 2 ช่อง 2'), 'ช่อง 1 อยู่ซ้าย ช่อง 2 อยู่ขวา');
    await page.click('#zbar [data-ed="undo"]');
    await page.waitForTimeout(100);
    ok(await page.locator('.zone.new').count() === 0, 'ย้อนกลับครั้งเดียว เอาปุ่มที่แบ่งออกหมดทั้งชุด');

    // แบบลากกรอบ
    await page.click('#zbar [data-ed="split"]');
    await page.waitForSelector('#sp-form');
    await page.fill('#sp-rows', '2');
    await page.click('#sp-ok');
    await page.waitForSelector('.stage.splitting');
    ok(/ลากกรอบครอบ/.test(await page.textContent('.edit-bar')), 'มีข้อความบอกให้ลากกรอบครอบชั้นทั้งหมด');
    await dragOn(page, 0.55, 0.3, 0.95, 0.7);
    await page.waitForSelector(zoneSel('ชั้น 6'));
    ok(await page.locator('.zone.new').count() === 2 && await page.locator('.stage.splitting').count() === 0,
       'ลากกรอบครั้งเดียวได้ "ชั้น 5" และ "ชั้น 6"');
    ok(Math.abs(await leftOf('ชั้น 5') - 55) < 1 && await topOf('ชั้น 6') > await topOf('ชั้น 5'),
       'ปุ่มอยู่ในกรอบที่ลาก เรียงบนลงล่าง');

    saves.length = 0;
    await page.click('#zbar [data-ed="save"]');
    await page.waitForFunction(() => /บันทึกแล้ว/.test(document.querySelector('#zbar [data-ed="save"]')?.textContent || ''),
                               null, { timeout: 20000 });
    ok(saves.length === 2, 'บันทึก 2 ปุ่มใหม่ = 2 คำขอ ครั้งเดียวจบ', String(saves.length));
    const names = (await placesApi()).filter(p => p.ParentID === cabId).map(p => p.Name);
    ok(names.includes('ชั้น 5') && names.includes('ชั้น 6'), 'ชั้น 5 และ ชั้น 6 อยู่ในตู้จริง', names.join(', '));
  }

  sec('บันทึกไม่ผ่าน → งานไม่หาย');
  {
    // มีคนอื่นสร้าง "ชั้น 7" ตัดหน้าระหว่างที่เรากำลังจัดวาง
    await page.click('#zbar [data-ed="split"]');
    await page.waitForSelector('#sp-form');
    await page.fill('#sp-rows', '1');
    ok(await page.inputValue('#sp-start') === '7', 'เลขเริ่มต่อจากชั้น 6 ที่เพิ่งบันทึก', await page.inputValue('#sp-start'));
    await page.click('#sp-whole');
    await page.waitForSelector(zoneSel('ชั้น 7'));
    await apiCall('place.save', { parentId: cabId, name: 'ชั้น 7', kind: 'SHELF' }, SESS.admin.session);
    await page.click('#zbar [data-ed="save"]');
    await page.waitForSelector('.toast.is-risk', { timeout: 20000 });
    ok(await page.locator('.zone.err').count() === 1, 'ปุ่มที่บันทึกไม่ผ่านยังอยู่ และมีกรอบสีแดง');
    ok(/ซ้ำ|อยู่แล้ว/.test(await page.textContent('.toast.is-risk')), 'บอกเหตุผลว่าทำไมไม่ผ่าน');
    await page.click('.zone.err');
    await page.fill('#zb-name', 'ชั้น 8');
    await page.press('#zb-name', 'Enter');
    await page.click('#zbar [data-ed="save"]');
    await page.waitForFunction(() => /บันทึกแล้ว/.test(document.querySelector('#zbar [data-ed="save"]')?.textContent || ''),
                               null, { timeout: 20000 });
    const names = (await placesApi()).filter(p => p.ParentID === cabId).map(p => p.Name);
    ok(names.includes('ชั้น 8'), 'เปลี่ยนชื่อแล้วบันทึกซ้ำผ่าน', names.join(', '));

    // ชั้น 8 กินเต็มรูป — เอาปุ่มออกจากรูป (ที่เก็บยังอยู่ ไปรอในรายการ "ยังไม่มีปุ่มบนรูป")
    await page.click(zoneSel('ชั้น 8'));
    await page.click('#zbar [data-ed="remove"]');
    ok(await page.locator(zoneSel('ชั้น 8')).count() === 0, 'เอาปุ่มออกจากรูปแล้วหายจากรูป');
    ok(await page.locator('#zbar .zb-chips [data-assign]', { hasText: 'ชั้น 8' }).count() === 1,
       'ชื่อไปรออยู่ในแถบ "ยังไม่มีปุ่มบนรูป" วางใหม่ได้');
    await page.click('#zbar [data-ed="save"]');
    await page.waitForFunction(() => /บันทึกแล้ว/.test(document.querySelector('#zbar [data-ed="save"]')?.textContent || ''),
                               null, { timeout: 20000 });
    const s8 = (await placesApi()).find(p => p.Name === 'ชั้น 8' && p.ParentID === cabId);
    ok(s8 && s8.W === '' , 'ที่เก็บชั้น 8 ยังอยู่ แต่ไม่มีตำแหน่งบนรูปแล้ว', s8 && String(s8.W));
  }

  page.off('request', onReq);
  await page.click('[data-act="toggle-edit"]');
  await page.waitForTimeout(300);

  sec('ดูบนแผนผังจากหน้าคลัง');
  await page.click('#rail-nav [data-page="stock"]');
  await page.waitForSelector('#tbody tr');
  await page.fill('#q', '');
  await page.waitForTimeout(400);
  await page.click('#tbody tr:first-child .name-btn');
  await page.waitForSelector('dialog .kv');
  const mapBtn = page.locator('[data-act="showmap"]').first();
  if (await mapBtn.count()) {
    await mapBtn.click({ timeout: 15000, force: true });
    await page.waitForSelector('.stage, .room-card', { timeout: 20000 });
    ok(true, 'กด "ดูบนแผนผัง" แล้วไปที่แผนผังของที่เก็บนั้น');
  } else {
    // ล็อตแรกของตารางอาจยังไม่ได้ผูกที่เก็บ — กรณีนั้นไม่มีปุ่มนี้ ถือว่าถูกต้อง
    ok(!/ดูบนแผนผัง/.test(await page.textContent('dialog .kv')),
       'ล็อตที่ยังไม่ผูกที่เก็บ ไม่มีปุ่มดูบนแผนผัง (ถูกต้อง)');
  }
  await closeDialogs(page);

  sec('สลับหน้าไปมาแล้ว กดเปิดครั้งเดียวต้องได้หน้าต่างเดียว (กดกากบาทครั้งเดียวก็ปิด)');
  {
    // เดิมหน้าแผนผัง/ตัวเลือกผูกตัวรับคลิกไว้กับ #main ทุกครั้งที่เข้า → ซ้อนกันหลายชุด
    await closeDialogs(page);
    for (let i = 0; i < 3; i++) {
      await page.click('#rail-nav [data-page="map"]');
      await page.waitForSelector('.room-card, .stage, .crumbs', { timeout: 20000 });
      await page.click('#rail-nav [data-page="settings"]');
      await page.waitForSelector('#set-body .set-block', { timeout: 20000 });
      await page.click('#rail-nav [data-page="stock"]');
      await page.waitForSelector('#tbody tr', { timeout: 20000 });
    }
    await page.fill('#q', '');
    await page.waitForTimeout(400);
    await page.click('#tbody tr:first-child .name-btn');
    await page.waitForSelector('dialog .kv');
    await page.waitForTimeout(300);
    ok(await page.locator('dialog[open]').count() === 1, 'หน้าคลัง: กดชื่อรายการครั้งเดียวได้หน้าต่างเดียว',
       String(await page.locator('dialog[open]').count()));
    await page.locator('dialog[open] .modal-x').first().click();
    await page.waitForTimeout(200);
    ok(await page.locator('dialog[open]').count() === 0, 'กดกากบาทครั้งเดียวก็ปิดหมด',
       String(await page.locator('dialog[open]').count()));

    await page.click(`${chemRow} >> nth=0 >> [data-tx="ISSUE"]`);
    await page.waitForTimeout(300);
    ok(await page.locator('dialog[open]').count() === 1, 'หน้าคลัง: กดปุ่ม "เบิก" ครั้งเดียวได้หน้าต่างเดียว',
       String(await page.locator('dialog[open]').count()));
    await closeDialogs(page);

    // บนหน้าแผนผังเองก็ต้องไม่ซ้อน — เปิดห้องแรกแล้วกดรายการแรกที่เห็น
    await page.click('#rail-nav [data-page="map"]');
    await page.waitForSelector('.room-card, .stage, .crumbs', { timeout: 20000 });
    await page.click('#rail-nav [data-page="map"]');
    await page.waitForSelector('.room-card, .stage, .crumbs', { timeout: 20000 });
    const roomCard = page.locator('.room-card').first();
    if (await roomCard.count()) {
      await roomCard.click();
      await page.waitForSelector('.crumbs', { timeout: 20000 });
    }
    const row = page.locator('#side .u-row').first();
    if (await row.count()) {
      await row.click();
      await page.waitForSelector('dialog .kv');
      await page.waitForTimeout(300);
      ok(await page.locator('dialog[open]').count() === 1, 'หน้าแผนผัง: กดรายการครั้งเดียวได้หน้าต่างเดียว',
         String(await page.locator('dialog[open]').count()));
    }
    await closeDialogs(page);

    // "รับเข้าที่ชั้นนี้" ต้องเลือกที่เก็บนั้นไว้ให้ในฟอร์มเลย
    const kid = page.locator('#side [data-pick]').first();
    if (await kid.count()) {
      const kidId = await kid.getAttribute('data-pick');
      await kid.click();
      await page.waitForSelector('[data-act="add-item-child"]');
      await page.click('[data-act="add-item-child"]');
      await page.waitForSelector('#it-form [name=placeId]');
      ok(await page.inputValue('#it-form [name=placeId]') === kidId, 'กด "รับเข้าที่ชั้นนี้" แล้วฟอร์มเลือกที่เก็บนั้นไว้ให้',
         await page.inputValue('#it-form [name=placeId]') + ' ≠ ' + kidId);
      await closeDialogs(page);
    }
    await page.click('#rail-nav [data-page="stock"]');
    await page.waitForSelector('#tbody tr', { timeout: 20000 });
  }

  sec('ติ๊กเลือกหลายรายการในหน้าคลัง แล้วย้ายที่เก็บพร้อมกัน');
  {
    await page.fill('#q', '');
    await page.waitForTimeout(400);
    const boxes = page.locator('#tbody input[type="checkbox"][data-lot]');
    const lotA = await boxes.nth(0).getAttribute('data-lot');
    const lotB = await boxes.nth(1).getAttribute('data-lot');
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    ok(await page.locator('#bulk-move').isVisible(), 'เลือกแล้วมีปุ่ม "ย้ายที่เก็บ" ในแถบด้านบน');
    await page.click('#bulk-move');
    await page.waitForSelector('dialog #mv-to');
    ok(/2 ล็อต/.test(await page.textContent('dialog[open] .modal-head')), 'หน้าต่างย้ายบอกว่าย้าย 2 ล็อต',
       await page.textContent('dialog[open] .modal-head'));
    const dest = await page.$eval('dialog #mv-to', s => [...s.options].map(o => o.value).filter(Boolean).pop());
    await page.selectOption('dialog #mv-to', dest);
    await page.click('dialog #mv-ok');
    await page.waitForSelector('dialog[open]', { state: 'detached', timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(800);

    const snap = await apiCall('snapshot', {}, SESS.admin.session);
    const lf = snap.lots.fields;
    const placeOfLot = id => (snap.lots.rows.find(r => String(r[lf.indexOf('LotID')]) === id) || [])[lf.indexOf('PlaceID')];
    ok(placeOfLot(lotA) === dest && placeOfLot(lotB) === dest, 'ทั้ง 2 ล็อตย้ายไปที่เก็บใหม่จริงในหลังบ้าน',
       `${placeOfLot(lotA)} ${placeOfLot(lotB)} → ${dest}`);
    ok(await page.locator('#bulk').isHidden(), 'ย้ายเสร็จแล้วล้างรายการที่เลือกไว้');
    ok(await page.locator('#tbody input[type="checkbox"]:checked').count() === 0, 'ไม่มีช่องที่ยังติ๊กค้าง');

    // หน้าแผนผังต้องเห็นตรงกันทันที (ใช้ snapshot ชุดเดียวกับหน้าคลัง)
    const destPath = await page.evaluate(async id => {
      const s = await import('./js/search.js');
      return s.placeOf(id) ? s.placeOf(id).pathText : '';
    }, dest);
    const inDest = await page.evaluate(async id => {
      const s = await import('./js/search.js');
      return s.lotsIn(id, false).map(it => it.lotId);
    }, dest);
    ok(inDest.includes(lotA) && inDest.includes(lotB), 'ข้อมูลในเครื่องเห็น 2 ล็อตอยู่ในที่เก็บใหม่ (แผนผังตรงกัน)', destPath);
  }

  sec('ตัวกรองที่เก็บไล่ลำดับชั้นตามแผนผัง (ห้อง › ตู้ › ชั้น)');
  {
    await page.fill('#q', '');
    await page.waitForTimeout(300);
    if (await page.locator('#f-reset:not(.hidden)').count()) await page.click('#f-reset');
    await page.waitForTimeout(200);
    const tree = await page.evaluate(async () => {
      const s = await import('./js/search.js');
      const pick = id => { const p = s.placeOf(id); return { id: p.id, name: p.name, children: p.children }; };
      return s.getRoots().map(pick).map(r => Object.assign(r, { kids: r.children.map(pick) }));
    });
    const room = tree.find(r => r.kids.some(k => k.children.length)) || tree[0];
    ok(await page.locator('#f-place select').count() === 1, 'ยังไม่เลือกห้อง มีช่องที่เก็บช่องเดียว');

    await page.selectOption('#f-place select[data-level="0"]', room.id);
    await page.waitForSelector('#f-place select[data-level="1"]');
    const lvl1 = await page.$$eval('#f-place select[data-level="1"] option', os => os.map(o => o.value).filter(Boolean));
    ok(JSON.stringify(lvl1) === JSON.stringify(room.children),
       'เลือกห้องแล้ว ช่องถัดไปมีเฉพาะตู้/โต๊ะในห้องนั้น', JSON.stringify(lvl1));
    const roomRows = await page.locator('#tbody tr').count();
    ok(roomRows > 0, 'เลือกแค่ห้อง เห็นของทุกชั้นในห้องนั้น', String(roomRows));

    // จุดที่เคยพัง: เลือกห้องก่อน แล้วเลือกชั้น → ต้องมีผล
    const cab = room.kids.find(k => k.children.length) || room.kids[0];
    await page.selectOption('#f-place select[data-level="1"]', cab.id);
    await page.waitForTimeout(250);
    if (cab.children.length) {
      await page.waitForSelector('#f-place select[data-level="2"]');
      const shelfOpts = await page.$$eval('#f-place select[data-level="2"] option',
        os => os.filter(o => o.value && !/\(0\)/.test(o.textContent)).map(o => o.value));
      await page.selectOption('#f-place select[data-level="2"]', shelfOpts[0]);
      await page.waitForTimeout(250);
      const n = await page.locator('#tbody tr').count();
      const want = await page.evaluate(async id => {
        const s = await import('./js/search.js');
        return s.lotsIn(id, true).length;
      }, shelfOpts[0]);
      ok(n === want && n > 0, 'เลือกห้อง แล้วเลือกตู้ แล้วเลือกชั้น ได้ผลตรงกับของในชั้นนั้น', `${n} vs ${want}`);
      ok(await page.locator('#tbody tr:has-text("ยังไม่ระบุ")').count() === 0, 'ไม่มีของจากที่อื่นปนมา');

      // เปลี่ยนห้อง → ระดับที่ลึกกว่าต้องถูกล้าง
      await page.selectOption('#f-place select[data-level="1"]', '');
      await page.waitForTimeout(250);
      ok(await page.locator('#f-place select[data-level="2"]').count() === 0, 'ล้างระดับตู้แล้ว ช่องชั้นหายไปด้วย');
      ok(await page.locator('#tbody tr').count() === roomRows, 'กลับไปเห็นของทั้งห้องเหมือนเดิม');
    }

    // คลิกที่เก็บในตาราง = กรองที่เก็บนั้น
    await page.click('#f-reset');
    await page.waitForTimeout(250);
    const locBtn = page.locator('#tbody .loc-btn').first();
    const locId = await locBtn.getAttribute('data-filter-place');
    await locBtn.click();
    await page.waitForTimeout(300);
    const deepest = await page.$$eval('#f-place select', ss => ss.map(s => s.value).filter(Boolean).pop());
    ok(deepest === locId, 'คลิกที่เก็บในตารางแล้วตัวกรองเลือกที่เก็บนั้นให้', `${deepest} ≠ ${locId}`);
    ok(await page.locator(`#tbody .loc-btn:not([data-filter-place="${locId}"])`).count() === 0,
       'ตารางเหลือเฉพาะของในที่เก็บนั้น');

    // พิมพ์ชื่อที่เก็บในช่องค้นหาได้
    await page.click('#f-reset');
    await page.fill('#q', cab.name);
    await page.waitForTimeout(300);
    const byName = await page.locator('#tbody tr').count();
    const inCab = await page.evaluate(async id => (await import('./js/search.js')).lotsIn(id, true).length, cab.id);
    ok(byName >= inCab && inCab > 0, 'พิมพ์ชื่อตู้ในช่องค้นหาแล้วเจอของในตู้นั้น', `${byName} / ${inCab}`);

    // ตัวกรองอื่นเหลือเฉพาะค่าที่ยังมีของ
    await page.click('#f-reset');
    await page.selectOption('#f-place select[data-level="0"]', room.id);
    await page.waitForTimeout(250);
    const supOpts = await page.$$eval('#f-supplier option', os => os.map(o => o.value).filter(Boolean));
    const supInRoom = await page.evaluate(async id => {
      const s = await import('./js/search.js');
      return [...new Set(s.lotsIn(id, true).map(it => String(it.supplier)).filter(Boolean))].sort();
    }, room.id);
    ok(JSON.stringify([...supOpts].sort()) === JSON.stringify(supInRoom),
       'เลือกห้องแล้ว ตัวเลือกผู้จำหน่ายเหลือเฉพาะที่มีของในห้องนั้น', JSON.stringify(supOpts));
    await page.click('#f-reset');
    await page.waitForTimeout(250);
  }

  sec('สิทธิ์ viewer');
  const vp = await openAs(browser, 'viewer');
  ok(await vp.locator('#rail-nav button').count() === 2, 'viewer เห็นเมนู 2 ปุ่ม (แผนผัง + คลัง)',
     String(await vp.locator('#rail-nav button').count()));
  ok(await vp.locator('#tbody .qa').count() === 0, 'viewer ไม่เห็นปุ่มลัดทำรายการ');
  await vp.click('#tbody tr:first-child .name-btn');
  await vp.waitForSelector('dialog .kv');
  ok(await vp.locator('dialog .actions').count() === 0, 'viewer ไม่เห็นปุ่มคำสั่งในรายละเอียด');
  await vp.click('dialog [data-tab="hist"]');
  await vp.waitForSelector('dialog .hist li, dialog .empty');
  ok(await vp.locator('dialog .hist [data-cancel]').count() === 0, 'viewer ไม่เห็นปุ่มยกเลิกรายการ');
  ok((await vp.locator('dialog .hist li').count()) > 0, 'viewer ดูประวัติได้');

  // ═══════════════════════════════════════════════════════════════════════
  sec('ผู้ดูแลระบบและมือถือ');
  const ap = await openAs(browser, 'admin');
  ok(await ap.locator('#rail-nav button').count() === 5, 'admin เห็นเมนูครบ 5 ปุ่ม',
     String(await ap.locator('#rail-nav button').count()));

  await ap.click('#rail-nav [data-page="settings"]');
  await ap.waitForSelector('.set-block');
  const adminRoom = ap.locator('[data-type="Room"]');
  ok(await adminRoom.locator('[data-rm]').count() > 0, 'admin เห็นปุ่มลบค่า');
  await adminRoom.locator('.chip-del', { hasText: 'Room 999' }).locator('button').click();
  await ap.waitForSelector('#cf-ok');
  await ap.click('#cf-ok');
  await ap.waitForFunction(
    () => !/Room 999/.test(document.querySelector('[data-type="Room"]').textContent),
    null, { timeout: 15000 });
  ok(true, 'admin ลบค่าออกจากรายการได้ (มีกล่องยืนยันก่อน)');
  await ap.screenshot({ path: SHOTS + '/06-settings-admin.png' });

  // ═══════════════════════════════════════════════════════════════════════
  sec('นำเข้าไฟล์ "ดาวน์โหลด CSV" ของระบบเดิมผ่านหน้าจอ');
  {
    const FIX_V2 = path.join(__dirname, 'fixtures', 'hbt-v2-export.csv');
    const onConfirm = d => d.accept();
    ap.on('dialog', onConfirm);
    await ap.click('#rail-nav [data-page="import"]');
    await ap.waitForSelector('#file', { state: 'attached' });
    ok(/สารเคมี/.test(await ap.textContent('#imp-kind-note')), 'หน้านำเข้าบอกว่าของจากระบบเดิมจะเป็นชนิดสารเคมี');

    await ap.setInputFiles('#file', FIX_V2);
    await ap.click('#btn-check');
    await ap.waitForSelector('#report .stats', { timeout: 20000 });
    const ready = await ap.textContent('#report .stat:first-child .v');
    ok(ready.trim() === '5', 'ตรวจไฟล์แล้วพร้อมนำเข้า 5 ล็อต', ready);
    ok(!/ไม่รู้จัก/.test(await ap.textContent('#report')), 'ไม่มีคอลัมน์ที่ระบบไม่รู้จัก');

    await ap.click('#btn-commit');
    await ap.waitForSelector('#report .note-ok', { timeout: 20000 });
    ok(/เพิ่มล็อต 5 ล็อต/.test(await ap.textContent('#report .note-ok')), 'นำเข้าแล้วได้ 5 ล็อต');

    // ตรวจว่ายอดและชนิดที่หน้าคลังตรงกับไฟล์
    await ap.click('#rail-nav [data-page="stock"]');
    await ap.waitForSelector('#tbody tr');
    await ap.fill('#q', 'โซเดียมไฮดรอกไซด์');
    await ap.waitForTimeout(300);
    ok(await ap.locator('#tbody tr').count() === 1, 'ค้นเจอล็อตที่นำเข้า (ชื่อภาษาไทย)');
    const row = await ap.textContent('#tbody tr:first-child');
    ok(/125\.5/.test(row), 'ยอดคงเหลือเท่ากับ Balance ในไฟล์', row.replace(/\s+/g, ' ').slice(0, 120));
    ok(await ap.locator('#tbody tr:first-child .kind-chem').count() === 1, 'ล็อตที่นำเข้ามีป้ายสารเคมี');
    await ap.fill('#q', '');

    // นำเข้าไฟล์เดิมซ้ำ — ต้องไม่มีอะไรให้นำเข้า
    await ap.click('#rail-nav [data-page="import"]');
    await ap.waitForSelector('#file', { state: 'attached' });
    await ap.setInputFiles('#file', FIX_V2);
    await ap.click('#btn-check');
    await ap.waitForSelector('#report .stats', { timeout: 20000 });
    ok((await ap.textContent('#report .stat:first-child .v')).trim() === '0', 'นำเข้าไฟล์เดิมซ้ำ: พร้อมนำเข้า 0');
    ok(await ap.locator('#btn-commit.hidden').count() === 1, 'นำเข้าซ้ำแล้วไม่มีปุ่มบันทึกให้กด');
    ap.off('dialog', onConfirm);
    await ap.click('#rail-nav [data-page="stock"]');
    await ap.waitForSelector('#tbody tr');
  }

  const mob = await openAs(browser, 'staff',
    { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  ok(!(await mob.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)),
     'มือถือ: หน้าไม่เลื่อนซ้ายขวา');
  await mob.click('#tbody tr:first-child .name-btn');
  await mob.waitForSelector('dialog .kv');
  await mob.screenshot({ path: SHOTS + '/05-mobile-detail.png' });
  ok(!(await mob.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)),
     'มือถือ: หน้าต่างรายละเอียดไม่ทำให้จอล้น');

  // ═══════════════════════════════════════════════════════════════════════
  sec('รูปของล็อต: เลือก → ดูก่อน → อัปโหลด');
  let picLotId = '';
  {
    const pp = await openAs(browser, 'staff');
    await pp.fill('#q', 'niacinamide');
    await pp.waitForTimeout(300);
    await pp.click('#tbody tr:first-child .name-btn');
    await pp.waitForSelector('dialog .kv');
    picLotId = await pp.locator('dialog .kv .mono').first().textContent();
    picLotId = picLotId.trim();

    ok(await pp.locator('[data-act="photos"]').count() === 1, 'หน้ารายละเอียดล็อตมีปุ่มรูปภาพ');
    await pp.click('[data-act="photos"]');
    await pp.waitForSelector('[data-pick="file"]');
    ok(await pp.locator('[data-pick="cam"]').count() === 0, 'เดสก์ท็อปไม่โชว์ปุ่มถ่ายรูป (กดไปก็ได้แค่หน้าต่างเลือกไฟล์)');
    ok(await pp.locator('[data-act="camlot"], [data-act="cammat"]').count() === 0,
       'เดสก์ท็อปไม่โชว์ปุ่มลัดถ่ายรูปในหน้ารายละเอียด');

    // เลือก 2 รูป → ต้องเข้าแถบรอ ไม่ใช่อัปขึ้นทันที
    await choose(pp, () => pp.click('[data-pick="file"]'), [FIX_ROOM, FIX_CAB]);
    await pp.waitForSelector('.pd-stage');
    ok(await pp.locator('.pd-sitem').count() === 2, 'รูปที่เลือกเข้าแถบรอ 2 รูป');
    ok(await pp.locator('.pd-grid .pd-item').count() === 0, 'ยังไม่ส่งขึ้นเซิร์ฟเวอร์จนกว่าจะกดอัปโหลด');
    ok(/เพิ่มได้อีก 6 รูป/.test(await pp.locator('#pd-note').textContent()), 'บอกโควตาที่เหลือหลังหักรูปที่เลือกไว้');

    // เอาออก 1 รูป แล้วเลือกเข้ามาใหม่
    await pp.locator('[data-unstage]').first().click();
    ok(await pp.locator('.pd-sitem').count() === 1, 'กด ✕ เอารูปออกจากแถบรอได้');
    await choose(pp, () => pp.click('.pd-stage [data-pick="file"]'), [FIX_ROOM]);
    await pp.waitForFunction(() => document.querySelectorAll('.pd-sitem').length === 2, null, { timeout: 10000 });
    ok(true, 'กด "+ เลือกเพิ่ม" จากในแถบรอได้');

    // หมุนรูปแนวนอน 90° แล้วอัปโหลด — ไฟล์ที่เก็บจริงต้องกลายเป็นแนวตั้ง
    await pp.locator('.pd-sitem').last().locator('[data-rot]').click();
    await pp.waitForTimeout(200);
    await pp.click('[data-up="go"]');
    await pp.waitForFunction(() => document.querySelectorAll('.pd-grid .pd-item').length === 2,
                             null, { timeout: 30000 });
    ok(await pp.locator('.pd-sitem').count() === 0, 'อัปเสร็จแล้วแถบรอว่าง');

    const pics = await photosOfApi('LOT', picLotId);
    ok(pics.length === 2, 'หลังบ้านเก็บรูปของล็อตนี้ 2 รูป', String(pics.length));
    const turned = pics[1];
    ok(turned.h > turned.w, 'รูปแนวนอนที่สั่งหมุนถูกบันทึกเป็นแนวตั้งจริง (หมุนที่ไฟล์ ไม่ใช่แค่ CSS)',
       turned.w + 'x' + turned.h);
    ok(Math.max(turned.w, turned.h) <= 1100, 'ย่อรูปก่อนส่งตามขนาดที่ตั้งไว้', turned.w + 'x' + turned.h);

    // ปิดหน้าต่างรูป แล้วรูปต้องโผล่บนแถบรูปย่อของหน้ารายละเอียด
    await closeDialogs(pp);
    await pp.click('#tbody tr:first-child .name-btn');
    await pp.waitForSelector('dialog .kv');
    ok(await pp.locator('.ph-strip .ph-thumb').count() === 2, 'หน้ารายละเอียดโชว์รูปย่อของล็อต');
    await pp.screenshot({ path: SHOTS + '/09-lot-photos.png' });
    await closeDialogs(pp);

    // รูปย่อขึ้นในตารางคลังด้วย
    await pp.waitForFunction(() => document.querySelectorAll('#tbody .cell-pic:not(.is-none)').length > 0,
                             null, { timeout: 20000 });
    ok(true, 'ตารางคลังโชว์รูปย่อของล็อตที่มีรูป');
  }

  // ═══════════════════════════════════════════════════════════════════════
  sec('รูปของสาร และการยืมรูปมาแสดง');
  {
    const mp = await openAs(browser, 'staff');
    await mp.fill('#q', 'niacinamide');
    await mp.waitForTimeout(300);
    await mp.click('#tbody tr:first-child .name-btn');
    await mp.waitForSelector('dialog .kv');
    await mp.click('[data-tab="info"]');
    await mp.waitForSelector('[data-act="matphotos"]');

    await mp.click('[data-act="matphotos"]');
    await mp.waitForSelector('[data-pick="file"]');
    await choose(mp, () => mp.click('[data-pick="file"]'), [FIX_CAB]);
    await mp.waitForSelector('.pd-stage');
    await mp.click('[data-up="go"]');
    await mp.waitForFunction(() => document.querySelectorAll('.pd-grid .pd-item').length === 1,
                             null, { timeout: 30000 });

    ok(true, 'เพิ่มรูประดับสารได้');
    await closeDialogs(mp);

    // ล็อตอื่นของสารเดียวกันที่ยังไม่มีรูปของตัวเอง ต้องยืมรูปสารมาแสดง
    await mp.reload();
    await mp.waitForSelector('#tbody tr');
    await mp.fill('#q', 'niacinamide');
    await mp.waitForTimeout(400);
    const rows = await mp.locator('#tbody tr').count();
    ok(rows >= 1, 'มีล็อตของสารนี้ให้ตรวจ', String(rows));
    const withPic = await mp.locator('#tbody .cell-pic:not(.is-none)').count();
    ok(withPic === rows, 'ทุกล็อตของสารนี้มีรูปแสดง (ล็อตที่ไม่มีรูปของตัวเองยืมรูปของสารมา)',
       withPic + '/' + rows);

    const borrowRow = mp.locator('#tbody tr').last();
    await borrowRow.locator('.name-btn').click();
    await mp.waitForSelector('dialog .kv');
    const hint = await mp.locator('.ph-hint').first().textContent().catch(() => '');
    ok(/ยืม|รูปของสาร/.test(hint) || await mp.locator('.ph-thumb').count() > 0,
       'หน้ารายละเอียดบอกว่ากำลังแสดงรูปของสาร');
    await closeDialogs(mp);
  }

  // ═══════════════════════════════════════════════════════════════════════
  sec('แนบรูปตั้งแต่ตอนรับเข้าล็อตใหม่');
  {
    const fp = await openAs(browser, 'staff');
    await fp.click('#btn-add');
    await fp.waitForSelector('#it-form');
    await fp.fill('[name=inci]', 'Photo Test Material');
    await fp.fill('[name=unit]', 'g');
    await fp.fill('[name=qty]', '250');
    await pickPlace(fp);

    ok(await fp.locator('[data-pic-add="file"]').count() === 1, 'ฟอร์มรับเข้ามีช่องแนบรูป');
    await choose(fp, () => fp.click('[data-pic-add="file"]'), [FIX_CAB, FIX_ROOM]);
    await fp.waitForSelector('#f-pics .pd-sitem');
    ok(await fp.locator('#f-pics .pd-sitem').count() === 2, 'แนบรูปไว้ 2 รูปก่อนบันทึก');
    ok(await fp.inputValue('[name=qty]') === '250', 'เลือกรูปแล้วค่าที่กรอกไว้ไม่หาย');

    await fp.locator('#f-pics [data-pic-del]').first().click();
    ok(await fp.locator('#f-pics .pd-sitem').count() === 1, 'เอารูปออกก่อนบันทึกได้');

    await fp.click('#it-ok');
    await fp.waitForSelector('#it-form', { state: 'detached', timeout: 40000 });
    ok(true, 'บันทึกล็อตใหม่พร้อมรูปสำเร็จ');

    const snap = await apiCall('snapshot', {}, SESS.admin.session);
    const lf = snap.lots.fields;
    const newLot = snap.lots.rows
      .map(r => ({ id: r[lf.indexOf('LotID')], mat: r[lf.indexOf('MaterialID')] }))
      .slice(-1)[0];
    const pics = await photosOfApi('LOT', newLot.id);
    ok(pics.length === 1, 'รูปถูกผูกกับล็อตที่เพิ่งสร้าง', String(pics.length));
  }

  // ═══════════════════════════════════════════════════════════════════════
  sec('มือถือ: ปุ่มถ่ายรูป และสิทธิ์ viewer');
  {
    const mob = await openAs(browser, 'staff',
      { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await mob.fill('#q', 'niacinamide');
    await mob.waitForTimeout(300);
    await mob.click('#tbody tr:first-child .name-btn');
    await mob.waitForSelector('dialog .kv');
    await mob.click('[data-act="photos"]');
    await mob.waitForSelector('[data-pick="file"]');
    ok(await mob.locator('[data-pick="cam"]').count() === 1, 'มือถือเห็นปุ่ม "ถ่ายรูป"');
    ok(!(await mob.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)),
       'มือถือ: หน้าต่างรูปไม่ทำให้จอล้น');
    await mob.screenshot({ path: SHOTS + '/10-photos-mobile.png' });

    const vp = await openAs(browser, 'viewer');
    await vp.fill('#q', 'niacinamide');
    await vp.waitForTimeout(300);
    await vp.click('#tbody tr:first-child .name-btn');
    await vp.waitForSelector('dialog .kv');
    ok(await vp.locator('.ph-thumb').count() > 0, 'viewer เห็นรูป');
    await vp.click('[data-act="photos"]');
    await vp.waitForSelector('.pd-grid');
    ok(await vp.locator('[data-pick]').count() === 0, 'viewer เพิ่มรูปไม่ได้');
    ok(await vp.locator('[data-del]').count() === 0, 'viewer ลบรูปไม่ได้');
  }

  // ═══════════════════════════════════════════════════════════════════════
  sec('มือถือ: จัดวางปุ่มชั้นด้วยนิ้ว');
  {
    const mm = await openAs(browser, 'staff',
      { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const cabId = (await placesApi()).find(p => p.Name === 'ตู้เก็บสารไวไฟ').PlaceID;
    await mm.evaluate(() => { location.hash = '#/map'; });
    await mm.waitForSelector('.room-card');
    await mm.tap('.room-card');
    await mm.waitForSelector('.zone[title="ตู้เก็บสารไวไฟ"]');
    await mm.tap('.zone[title="ตู้เก็บสารไวไฟ"]');
    await mm.waitForSelector('.side-card [data-go]');
    await mm.tap('.side-card [data-go]');
    await mm.waitForSelector('.zone[title="ชั้น 2"]');
    await mm.tap('[data-act="toggle-edit"]');
    await mm.waitForSelector('.stage.editing');

    await mm.evaluate(() => window.scrollTo(0, 0));
    await mm.waitForTimeout(200);
    const bar = await mm.locator('#zbar').boundingBox();
    ok(bar && bar.y >= 0 && bar.y + bar.height <= 844 + 1, 'มือถือ: แถบคำสั่งติดขอบล่างจอ เห็นได้โดยไม่ต้องเลื่อน',
       bar && `${Math.round(bar.y)}+${Math.round(bar.height)}`);

    await mm.tap('.zone[title="ชั้น 2"]');
    await mm.waitForSelector('#zbar [data-nudge="down"]');
    const nb = await mm.locator('#zbar [data-nudge="down"]').boundingBox();
    ok(nb.width >= 44 && nb.height >= 44, 'มือถือ: ปุ่มลูกศรใหญ่พอสำหรับนิ้ว (≥ 44px)', `${nb.width}×${nb.height}`);
    const hd = await mm.locator('.zone.sel .hd-se').boundingBox();
    ok(hd && hd.width >= 30, 'มือถือ: มุมปรับขนาดใหญ่ขึ้น (≥ 30px)', hd && String(hd.width));

    const top0 = parseFloat(await mm.locator('.zone[title="ชั้น 2"]').evaluate(e => e.style.top));
    await mm.tap('#zbar [data-nudge="down"]');
    await mm.tap('#zbar [data-nudge="down"]');
    const top1 = parseFloat(await mm.locator('.zone[title="ชั้น 2"]').evaluate(e => e.style.top));
    ok(Math.abs(top1 - (top0 + 1)) < 0.01, 'มือถือ: แตะลูกศรลง 2 ครั้ง ปุ่มเลื่อนลง 1%', `${top0} → ${top1}`);
    await mm.tap('#zbar [data-ed="deselect"]');

    // ลากด้วยนิ้วจริง (touch events) เพื่อสร้างปุ่มใหม่ — ขอบล่างของรูปต้องไม่ถูกแถบคำสั่งบัง
    await mm.evaluate(() => window.scrollTo(0, 0));
    await mm.evaluate(() => document.getElementById('stage').scrollIntoView({ block: 'start' }));
    await mm.waitForTimeout(200);
    const sb = await mm.locator('#stage').boundingBox();
    const cdp = await mm.context().newCDPSession(mm);
    const pt = (fx, fy) => [{ x: sb.x + sb.width * fx, y: sb.y + sb.height * fy }];
    const hit = await mm.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('#stage'), [pt(0.02, 0.955)[0].x, pt(0.02, 0.955)[0].y]);
    ok(hit, 'มือถือ: แถบคำสั่งไม่บังขอบล่างของรูป');
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(0.02, 0.955) });
    for (let i = 1; i <= 6; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(0.02 + 0.13 * i / 6, 0.955 + 0.035 * i / 6) });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await mm.waitForTimeout(300);
    ok(await mm.locator('.zone.new').count() === 1, 'มือถือ: ลากนิ้วบนที่ว่างของรูปแล้วได้ปุ่มใหม่',
       String(await mm.locator('.zone.new').count()));
    const newName = await mm.locator('.zone.new').getAttribute('title');
    ok(/^ชั้น \d+$/.test(newName || ''), 'มือถือ: ปุ่มใหม่ได้ชื่อชั้นถัดไปให้เอง', newName);
    ok(!(await mm.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)),
       'มือถือ: โหมดจัดวางไม่ทำให้จอล้น');
    await mm.screenshot({ path: SHOTS + '/13-map-edit-mobile.png' });

    // ใช้ click แทน tap: บน Chromium/Windows การแตะจำลองครั้งแรกหลังลากนิ้วผ่าน CDP ไม่เกิด click
    // (เป็นข้อจำกัดของการจำลองสัมผัส ไม่ใช่ของหน้าเว็บ — การแตะปุ่มอื่นด้านบนทดสอบด้วย tap แล้ว)
    await mm.locator('#zbar [data-ed="save"]').click();
    // รอจนบันทึกเสร็จ หรือมีข้อความแจ้งปัญหา — ถ้าไม่ผ่านให้เห็นเหตุผลจริง ไม่ใช่แค่หมดเวลา
    const saved = await mm.waitForFunction(() => {
      const b = document.querySelector('#zbar [data-ed="save"]');
      if (b && /บันทึกแล้ว/.test(b.textContent)) return 'ok';
      const t = document.querySelector('.toast.is-risk, .toast.is-warn');
      return t ? 'toast: ' + t.textContent : false;
    }, null, { timeout: 45000 }).then(h => h.jsonValue())
      .catch(async () => 'timeout: ' + await mm.evaluate(() =>
        (document.querySelector('#zbar [data-ed="save"]') || {}).textContent + ' | ' +
        [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' / ')));
    ok(saved === 'ok', 'มือถือ: กดบันทึกแล้วบันทึกครบ', saved);
    const all = (await placesApi()).filter(p => p.ParentID === cabId);
    const s2 = all.find(p => p.Name === 'ชั้น 2');
    ok(Math.abs(Number(s2.Y) * 100 - top1) < 0.01, 'มือถือ: บันทึกตำแหน่งที่ขยับด้วยลูกศรแล้ว', `${s2.Y} / ${top1}`);
    ok(all.some(p => p.Name === newName && p.W !== ''), 'มือถือ: ปุ่มที่ลากด้วยนิ้วถูกบันทึก');
    await mm.context().close();
  }

  // ═══════════════════════════════════════════════════════════════════════
  sec('มือถือ: ปุ่มลัดถ่ายรูป → ยืนยัน → อัปโหลด');
  {
    const cm = await openAs(browser, 'staff',
      { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await cm.fill('#q', 'niacinamide');
    await cm.waitForTimeout(300);
    await cm.click('#tbody tr:first-child .name-btn');
    await cm.waitForSelector('dialog .kv');
    const camLotId = (await cm.locator('dialog .kv .mono').first().textContent()).trim();

    ok(await cm.locator('[data-act="camlot"]').count() === 1, 'มือถือเห็นปุ่มลัด "ถ่ายรูป" ของล็อตในหน้ารายละเอียด');
    await cm.click('[data-tab="info"]');
    await cm.waitForSelector('[data-act="matphotos"]');
    ok(await cm.locator('[data-act="cammat"]').count() === 1, 'มือถือเห็นปุ่มลัด "ถ่ายรูป" ของสารในแท็บข้อมูลรายการ');
    const camMatId = (await cm.locator('dialog .kv .mono').first().textContent()).trim();

    // ยกเลิกกล้อง → ต้องไม่มีหน้าต่างใหม่เปิดขึ้นมา และไม่มีรูปถูกส่ง
    const matBefore = (await photosOfApi('MATERIAL', camMatId)).length;
    const dlgBefore = await cm.locator('dialog[open]').count();
    await choose(cm, () => cm.click('[data-act="cammat"]'), []);
    await cm.waitForTimeout(1200);
    ok(await cm.locator('dialog[open]').count() === dlgBefore, 'กดยกเลิกกล้องแล้วไม่มีหน้าต่างค้าง');
    ok((await photosOfApi('MATERIAL', camMatId)).length === matBefore, 'กดยกเลิกกล้องแล้วไม่มีรูปถูกส่ง');

    // ถ่ายรูปของล็อต: ปุ่มต้องเปิดกล้องหลังตรง ๆ ไม่ใช่หน้าต่างเลือกไฟล์
    await cm.waitForSelector('[data-act="camlot"]');
    const lotBefore = (await photosOfApi('LOT', camLotId)).length;
    const [fc] = await Promise.all([cm.waitForEvent('filechooser'), cm.click('[data-act="camlot"]')]);
    ok(await fc.element().getAttribute('capture') === 'environment', 'ปุ่มลัดสั่งเปิดกล้องหลัง (capture=environment)');
    ok(!fc.isMultiple(), 'ถ่ายทีละรูป');
    await fc.setFiles([FIX_ROOM]);

    await cm.waitForSelector('.pd-confirm');
    const conf = await cm.locator('.pd-confirm').textContent();
    ok(conf.indexOf(camLotId) !== -1, 'หน้ายืนยันบอกรหัสล็อตที่จะแนบรูป', conf.trim());
    ok(await cm.locator('.pd-sitem').count() === 1, 'รูปที่ถ่ายเข้าแถบรอ ยังไม่ส่งจนกว่าจะกดอัปโหลด');
    ok(await cm.locator('.pd-stage.is-single').count() === 1, 'รูปเดียวโชว์ใหญ่ให้ตรวจ');
    ok((await photosOfApi('LOT', camLotId)).length === lotBefore, 'ยังไม่ส่งขึ้นเซิร์ฟเวอร์ก่อนยืนยัน');

    // ถ่ายใหม่ต้องแทนรูปเดิม ไม่ใช่เพิ่มเป็น 2 รูป
    await choose(cm, () => cm.click('[data-retake]'), [FIX_CAB]);
    await cm.waitForTimeout(300);
    ok(await cm.locator('.pd-sitem').count() === 1, 'กด "ถ่ายใหม่" แล้วรูปใหม่แทนรูปเดิม');
    ok(!(await cm.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)),
       'มือถือ: หน้ายืนยันไม่ทำให้จอล้น');
    await cm.screenshot({ path: SHOTS + '/11-camera-confirm.png' });

    await cm.click('[data-up="go"]');
    await cm.waitForFunction(() => !document.querySelector('.pd-stage'), null, { timeout: 30000 });
    const after = await photosOfApi('LOT', camLotId);
    ok(after.length === lotBefore + 1, 'ถ่ายแล้วรูปเข้าล็อตที่ถูกตัว 1 รูป', lotBefore + ' → ' + after.length);
    const last = after[after.length - 1];
    ok(last && last.h > last.w, 'รูปที่ส่งคือรูปที่ถ่ายใหม่ (แนวตั้ง) ไม่ใช่รูปแรกที่ถ่ายทิ้ง',
       last ? last.w + 'x' + last.h : '');
    ok((await photosOfApi('MATERIAL', camMatId)).length === matBefore, 'รูปไม่หลุดไปเข้าสาร');
    await closeDialogs(cm);

    // viewer บนมือถือต้องไม่เห็นปุ่มลัด
    const vm = await openAs(browser, 'viewer',
      { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await vm.fill('#q', 'niacinamide');
    await vm.waitForTimeout(300);
    await vm.click('#tbody tr:first-child .name-btn');
    await vm.waitForSelector('dialog .kv');
    ok(await vm.locator('[data-act="camlot"], [data-act="cammat"]').count() === 0, 'viewer บนมือถือไม่เห็นปุ่มลัดถ่ายรูป');
  }

  // ═══════════════════════════════════════════════════════════════════════
  sec('ล็อกอินด้วยรหัสผ่าน');
  {
    // เปิดหน้าเว็บแบบไม่มี session เลย — ต้องเห็นหน้าล็อกอิน
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'th-TH' });
    const lp = await ctx.newPage();
    lp.on('pageerror', e => errors.push('[pageerror] ' + e.message));
    await lp.goto(BASE);
    await lp.waitForSelector('#show-pass-login');
    ok(await lp.locator('#pass-login').isHidden(), 'เริ่มต้นซ่อนฟอร์มรหัสผ่านไว้ — Google เป็นหลัก');

    await lp.click('#show-pass-login');
    await lp.waitForSelector('#li-user', { state: 'visible' });
    ok(await lp.locator('#gsi-button').isHidden(), 'กดลิงก์แล้วสลับมาเป็นฟอร์มรหัสผ่าน');
    ok(await lp.locator('#google-copy').isHidden() && await lp.locator('#google-note').isHidden(),
       'โหมดรหัสผ่านซ่อนคำอธิบายที่พูดถึงบัญชี Google');
    ok(await lp.locator('#pass-copy').isVisible(), 'ขึ้นคำอธิบายของโหมดรหัสผ่านแทน');
    await lp.screenshot({ path: SHOTS + '/07-login-password.png' });

    // รหัสผิดต้องไม่พาเข้าระบบ และต้องขึ้นข้อความบอก
    await lp.fill('#li-user', 'student01');
    await lp.fill('#li-pass', 'ผิดแน่นอน9');
    await lp.click('#li-go');
    await lp.waitForSelector('#login-error:not(.hidden)', { timeout: 15000 });
    ok(await lp.locator('#app-view.hidden').count() === 1, 'รหัสผิดเข้าระบบไม่ได้');
    ok(/ไม่ถูกต้อง/.test(await lp.locator('#login-error').textContent()), 'ขึ้นข้อความว่าชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    ok(await lp.inputValue('#li-pass') === '', 'ล้างช่องรหัสผ่านให้พิมพ์ใหม่');

    // รหัสถูกต้อง → เข้าระบบได้ ใช้สิทธิ์ staff
    await lp.fill('#li-pass', 'LabTest2026x');
    await lp.click('#li-go');
    await lp.waitForSelector('#tbody tr', { timeout: 20000 });
    ok(true, 'ล็อกอินด้วยรหัสผ่านเข้าใช้งานได้');
    ok(/นักศึกษาช่วยงาน/.test(await lp.locator('#who').textContent()), 'แถบล่างแสดงชื่อผู้ใช้ที่ล็อกอิน');
    ok(/student01/.test(await lp.locator('#who').textContent()), 'แสดงชื่อผู้ใช้แทนอีเมล (บัญชีนี้ไม่มีอีเมล)');
    ok(await lp.locator('#btn-chpass').count() === 1, 'บัญชีรหัสผ่านมีปุ่มเปลี่ยนรหัสผ่าน');
    ok(await lp.locator('#rail-nav button').count() === 3, 'ได้เมนูเท่าสิทธิ์ staff',
       String(await lp.locator('#rail-nav button').count()));

    // เปลี่ยนรหัสผ่านเอง — พิมพ์ยืนยันไม่ตรงต้องไม่ผ่าน
    await lp.click('#btn-chpass');
    await lp.waitForSelector('#cp-old');
    await lp.fill('#cp-old', 'LabTest2026x');
    await lp.fill('#cp-new', 'LabTest2026z');
    await lp.fill('#cp-new2', 'LabTest2026q');
    await lp.click('#cp-ok');
    await lp.waitForSelector('.toast.is-risk', { timeout: 15000 });
    ok(await lp.locator('#cp-old').count() === 1, 'ยืนยันรหัสใหม่ไม่ตรงกัน หน้าต่างยังเปิดอยู่');

    await lp.fill('#cp-new2', 'LabTest2026z');
    await lp.click('#cp-ok');
    await lp.waitForSelector('dialog #cp-old', { state: 'detached', timeout: 20000 });
    ok(true, 'เปลี่ยนรหัสผ่านเองสำเร็จ');

    // session ใหม่ถูกเก็บแทนตัวเดิมแล้ว → ใช้งานต่อได้ไม่หลุด
    await lp.click('#rail-nav [data-page="stock"]');
    await lp.waitForSelector('#tbody tr', { timeout: 20000 });
    ok(await lp.locator('#app-view.hidden').count() === 0, 'เปลี่ยนรหัสแล้วยังใช้งานต่อได้ ไม่เด้งออก');
    await ctx.close();
  }

  // ═══════════════════════════════════════════════════════════════════════
  sec('หน้าผู้ใช้ระบบ: บัญชีสองชนิด');
  {
    const up = await openAs(browser, 'admin');
    await up.click('#rail-nav [data-page="users"]');
    await up.waitForSelector('#u-list table');

    ok(await up.locator('#kind-seg [data-kind="PASSWORD"]').count() === 1, 'มีปุ่มสลับไปสร้างบัญชีรหัสผ่าน');
    ok(await up.locator('#u-list .tag', { hasText: 'รหัสผ่าน' }).count() >= 1, 'รายชื่อบอกว่าบัญชีไหนเป็นบัญชีรหัสผ่าน');
    ok(await up.locator('#u-list [data-reset]').count() >= 1, 'บัญชีรหัสผ่านมีปุ่มตั้งรหัสใหม่');
    ok(await up.locator('#u-email').count() === 1, 'ฟอร์มเริ่มต้นเป็นบัญชี Google');

    await up.click('#kind-seg [data-kind="PASSWORD"]');
    await up.waitForSelector('#u-username');
    ok(await up.locator('#u-email').count() === 0, 'สลับเป็นบัญชีรหัสผ่านแล้วไม่มีช่องอีเมล');
    const roles = await up.$$eval('#u-role option', els => els.map(e => e.value));
    ok(roles.indexOf('admin') === -1, 'บัญชีรหัสผ่านเลือกสิทธิ์ admin ไม่ได้', roles.join(','));

    await up.fill('#u-username', 'helper02');
    await up.fill('#u-name', 'ผู้ช่วยคนที่สอง');
    await up.fill('#u-pass', 'LabTest2026x');
    await up.click('#add-form button[type="submit"]');
    await up.waitForFunction(
      () => /helper02/.test(document.querySelector('#u-list').textContent), null, { timeout: 20000 });
    ok(true, 'เพิ่มบัญชีรหัสผ่านจากหน้าเว็บได้');
    await up.screenshot({ path: SHOTS + '/08-users-both-kinds.png' });

    // ตั้งรหัสใหม่ให้บัญชีนั้น
    await up.locator('#u-list tr', { hasText: 'helper02' }).locator('[data-reset]').click();
    await up.waitForSelector('#pw-new');
    await up.fill('#pw-new', 'LabTest2026y');
    await up.click('#pw-ok');
    await up.waitForSelector('.toast.is-ok', { timeout: 20000 });
    ok(true, 'ตั้งรหัสใหม่ให้ผู้ใช้จากหน้าเว็บได้');
  }

  // ═══════════════════════════════════════════════════════════════════════
  sec('ถูกตัดสิทธิ์ระหว่างใช้งาน');
  {
    // ล็อกอินด้วยบัญชีรหัสผ่าน แล้วให้ admin ระงับบัญชีนั้นจากอีกแท็บ
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'th-TH' });
    const kp = await ctx.newPage();
    await kp.goto(BASE);
    await kp.click('#show-pass-login');
    await kp.fill('#li-user', 'helper02');
    await kp.fill('#li-pass', 'LabTest2026y');
    await kp.click('#li-go');
    await kp.waitForSelector('#tbody tr', { timeout: 20000 });

    const admin = await openAs(browser, 'admin');
    await admin.click('#rail-nav [data-page="users"]');
    await admin.waitForSelector('#u-list table');
    admin.on('dialog', d => d.accept());
    await admin.locator('#u-list tr', { hasText: 'helper02' }).locator('[data-toggle]').click();
    await admin.waitForSelector('.toast.is-ok', { timeout: 20000 });

    // คนที่ถูกระงับต้องถูกเด้งออกทันทีที่ทำอะไรต่อ ไม่ใช่รอ session หมดอายุ 8 ชั่วโมง
    await kp.click('#tbody tr:first-child .name-btn');
    await kp.waitForFunction(
      () => !document.querySelector('#login-view').classList.contains('hidden'),
      null, { timeout: 25000 });
    ok(true, 'ถูกระงับบัญชีแล้วเด้งกลับหน้าล็อกอินทันที');
    ok(/ระงับ|ล็อกอิน/.test(await kp.locator('#login-error').textContent()),
       'หน้าล็อกอินบอกเหตุผลที่ถูกเด้งออก');
    ok(await kp.evaluate(() => !localStorage.getItem('hbt.session')),
       'ลบ session ที่ใช้ไม่ได้ออกจากเครื่องแล้ว');
    ok(await kp.locator('dialog[open]').count() === 0, 'ไม่มีหน้าต่างย่อยค้างบังหน้าล็อกอิน');
    await ctx.close();
  }

  sec('ที่เก็บที่ล็อกไว้ และสิทธิ์ High User');
  {
    const places = await placesApi();
    const room = places.find(p => !p.ParentID && places.some(c => c.ParentID === p.PlaceID && c.Name === 'ตู้เก็บของใช้'));
    const cab2 = places.find(p => p.Name === 'ตู้เก็บของใช้');
    ok(!!room && !!cab2, 'พบตู้ที่จะล็อกในข้อมูลตัวอย่าง');
    const adminLotsBefore = (await apiCall('snapshot', {}, SESS.admin.session)).lots.rows.length;

    // ── admin ตั้งกฎจากหน้าต่างแก้ไขที่เก็บ ─────────────────────────────────
    const ad = await openAs(browser, 'admin');
    ok((await ad.locator('#role-line').textContent()).includes('ผู้ดูแลระบบ'), 'admin เห็นระดับของตัวเอง');
    await ad.evaluate(() => { location.hash = '#/map'; });
    await ad.waitForSelector(`.room-card[data-go="${room.PlaceID}"]`);
    await ad.click(`.room-card[data-go="${room.PlaceID}"]`);
    await ad.waitForSelector(`[data-pick="${cab2.PlaceID}"]`);
    await ad.click(`[data-pick="${cab2.PlaceID}"]`);
    await ad.click(`.side-card [data-go="${cab2.PlaceID}"]`);
    await ad.waitForSelector('[data-act="edit-place"]');
    await ad.click('[data-act="edit-place"]');
    await ad.waitForSelector('#pl-access');
    const opts = await ad.$$eval('#pl-access option', os => os.map(o => o.value));
    ok(JSON.stringify(opts) === JSON.stringify(['', 'staff', 'high_user', 'admin']),
       'ตัวเลือก "ใครเห็นที่เก็บนี้" มีทุกคน / staff / high_user / admin', JSON.stringify(opts));
    await ad.selectOption('#pl-access', 'high_user');
    await ad.click('#pl-ok');
    await ad.waitForSelector('.toast.is-ok', { timeout: 20000 });
    const after = (await placesApi()).find(p => p.PlaceID === cab2.PlaceID);
    ok(after.MinRole === 'high_user', 'บันทึกกฎลงหลังบ้านแล้ว', after.MinRole);
    await ad.waitForSelector('.view-head .tag-lock');
    ok((await ad.locator('.view-head .tag-lock').textContent()).includes('High User'), 'admin เห็นป้ายแม่กุญแจบนหน้าที่เก็บ');
    await ad.screenshot({ path: SHOTS + '/40-access-admin.png' });

    // ── staff: ตู้หายไปทั้งหมด ไม่ใช่ขึ้นว่าล็อก ────────────────────────────
    const st = await openAs(browser, 'staff');
    ok((await st.locator('#role-line').textContent()).trim() === '', 'staff ไม่เห็นระดับของตัวเอง');
    await st.evaluate(() => { location.hash = '#/map'; });
    await st.waitForSelector(`.room-card[data-go="${room.PlaceID}"]`);
    await st.click(`.room-card[data-go="${room.PlaceID}"]`);
    await st.waitForSelector('.kid-list');
    ok(await st.locator(`[data-pick="${cab2.PlaceID}"], [data-zone="${cab2.PlaceID}"]`).count() === 0,
       'staff ไม่เห็นตู้ที่ล็อกทั้งในรายการและบนรูป');
    ok(!(await st.locator('#map-body').textContent()).includes('ตู้เก็บของใช้'), 'ชื่อตู้ที่ล็อกไม่โผล่ที่ไหนเลย');
    ok(await st.locator('.tag-lock').count() === 0, 'staff ไม่เห็นป้ายแม่กุญแจ');
    await st.click('[data-act="edit-place"]');
    await st.waitForSelector('#pl-form');
    ok(await st.locator('#pl-access').count() === 0, 'staff ไม่เห็นตัวเลือกกฎในหน้าต่างแก้ไขที่เก็บ');
    await closeDialogs(st);
    const staffLots = (await apiCall('snapshot', {}, SESS.staff.session)).lots.rows.length;
    ok(staffLots < adminLotsBefore, 'ล็อตในตู้ที่ล็อกหายจากข้อมูลของ staff', staffLots + ' / ' + adminLotsBefore);
    await st.screenshot({ path: SHOTS + '/41-access-staff.png' });
    await st.context().close();

    // ── high_user: เห็นตู้ แต่ไม่รู้ระดับตัวเอง และตั้งกฎไม่ได้ ───────────────
    const hi = await openAs(browser, 'high');
    ok((await hi.locator('#role-line').textContent()).trim() === '', 'high_user ไม่เห็นระดับของตัวเอง');
    ok(await hi.evaluate(() => !localStorage.getItem('hbt.user').includes('high_user')), 'ข้อมูลผู้ใช้ในเครื่องไม่มีคำว่า high_user');
    await hi.evaluate(() => { location.hash = '#/map'; });
    await hi.waitForSelector(`.room-card[data-go="${room.PlaceID}"]`);
    await hi.click(`.room-card[data-go="${room.PlaceID}"]`);
    await hi.waitForSelector(`[data-pick="${cab2.PlaceID}"]`);
    ok(true, 'high_user เห็นตู้ที่ล็อกให้ high_user');
    ok(await hi.locator('.tag-lock').count() === 0, 'high_user ไม่เห็นป้ายแม่กุญแจ (ไม่รู้ว่าที่นี่ถูกล็อก)');
    ok(await hi.locator('[data-nav="users"], #rail-nav [data-page="users"]').count() === 0, 'high_user ไม่มีเมนูผู้ใช้ระบบ');
    await hi.context().close();

    // ── เครื่องเดียวกัน: admin ออก แล้ว staff เข้า ต้องไม่เห็นข้อมูลที่ค้างในเครื่อง ──
    {
      const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'th-TH' });
      const pg = await ctx.newPage();
      pg.on('pageerror', e => errors.push('[pageerror] ' + e.message));
      await pg.goto(BASE);
      await pg.evaluate(s => { localStorage.setItem('hbt.session', s.session); localStorage.setItem('hbt.user', JSON.stringify(s.user)); }, SESS.admin);
      await pg.goto(BASE + '#/map');
      await pg.reload();
      await pg.waitForSelector(`.room-card[data-go="${room.PlaceID}"]`);
      ok(await pg.evaluate(() => new Promise(r => {
        const q = indexedDB.open('hbt-stock'); q.onsuccess = () => {
          const g = q.result.transaction('kv').objectStore('kv').get('snapshot'); g.onsuccess = () => r(!!g.result);
        }; q.onerror = () => r(false);
      })), 'admin มีข้อมูลเก็บไว้ในเครื่องแล้ว');
      // สลับบัญชีโดยไม่ผ่านปุ่มออกจากระบบ (กรณีแย่สุด: ข้อมูลของ admin ยังค้างในเครื่อง)
      await pg.evaluate(s => { localStorage.setItem('hbt.session', s.session); localStorage.setItem('hbt.user', JSON.stringify(s.user)); }, SESS.staff);
      await pg.reload();
      await pg.waitForSelector(`.room-card[data-go="${room.PlaceID}"]`);
      await pg.click(`.room-card[data-go="${room.PlaceID}"]`);
      await pg.waitForSelector('.kid-list');
      ok(await pg.locator(`[data-pick="${cab2.PlaceID}"]`).count() === 0,
         'คนถัดไปบนเครื่องเดียวกันไม่เห็นข้อมูลของ admin ที่ค้างในเครื่อง');
      await ctx.close();
    }

    // ── admin ยกเลิกกฎ แล้ว staff เห็นอีกครั้ง ─────────────────────────────
    await ad.click('[data-act="edit-place"]');
    await ad.waitForSelector('#pl-access');
    ok(await ad.$eval('#pl-access', s => s.value) === 'high_user', 'หน้าต่างแก้ไขแสดงกฎที่ตั้งไว้');
    await ad.selectOption('#pl-access', '');
    await ad.click('#pl-ok');
    // รอหน้าต่างปิด ไม่ใช่รอ toast — toast "บันทึกแล้ว" จากการตั้งกฎรอบแรกอาจยังค้างอยู่
    // (แท็บ admin อยู่เบื้องหลังระหว่างทดสอบ staff/high_user ตัวจับเวลาจึงถูกหน่วง) ทำให้อ่านหลังบ้านก่อนบันทึกเสร็จ
    await ad.waitForSelector('#pl-access', { state: 'hidden', timeout: 20000 });
    ok(!(await placesApi()).find(p => p.PlaceID === cab2.PlaceID).MinRole, 'ยกเลิกกฎแล้ว');
    ok((await apiCall('snapshot', {}, SESS.staff.session)).lots.rows.length === adminLotsBefore, 'staff เห็นล็อตครบอีกครั้ง');

    // ── หน้าผู้ใช้: ตั้ง High User ได้เฉพาะบัญชี Google ──────────────────────
    await ad.evaluate(() => { location.hash = '#/users'; });
    await ad.waitForSelector('#u-list select[data-role-sel]');
    const gOpts = await ad.$$eval('#u-list select[data-kind="GOOGLE"][data-role-sel]', ss => ss[0] ? [...ss[0].options].map(o => o.value) : []);
    const pOpts = await ad.$$eval('#u-list select[data-kind="PASSWORD"][data-role-sel]', ss => ss[0] ? [...ss[0].options].map(o => o.value) : []);
    ok(gOpts.includes('high_user'), 'บัญชี Google ตั้งเป็น High User ได้', JSON.stringify(gOpts));
    ok(pOpts.length > 0 && !pOpts.includes('high_user'), 'บัญชีรหัสผ่านไม่มีตัวเลือก High User', JSON.stringify(pOpts));
    ok(await ad.$eval('#u-list select[data-id="high.c@rmutr.ac.th"]', s => s.value) === 'high_user', 'รายชื่อแสดงระดับ High User ให้ admin');
    await ad.context().close();
  }

  await browser.close();
  console.log(`\n${pass} ผ่าน / ${fail} ไม่ผ่าน`);
  const real = errors.filter(e => !/net::ERR_FAILED|Failed to load resource/.test(e));
  if (real.length) {
    console.log('\nข้อความ error ในเบราว์เซอร์:');
    [...new Set(real)].slice(0, 15).forEach(e => console.log('  ' + e));
  }
  process.exit(fail || real.length ? 1 : 0);
})().catch(e => {
  console.error('E2E ล้มเหลว:', (e.stack || e.message).split('\n').slice(0, 14).join(' | '));
  process.exit(2);
});
