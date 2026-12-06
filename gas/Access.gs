/**
 * ============================================================================
 *  Access.gs  —  ที่เก็บที่ล็อกไว้ให้เห็นเฉพาะบางระดับ (กฎการมองเห็น)
 * ============================================================================
 *
 *  admin ตั้งได้ทีละห้อง / ตู้ / ชั้น ว่า "ต้องมีสิทธิ์อย่างน้อยระดับไหนถึงจะเห็น"
 *  (คอลัมน์ MinRole ของตาราง Places) ค่าว่าง = ไม่จำกัด ทุกคนเห็นเหมือนเดิม
 *
 *  กฎไหลลงข้างล่าง: ที่เก็บจะ "มองเห็น" ได้ก็ต่อเมื่อผ่านกฎของตัวเองและของทุกชั้นที่ครอบอยู่
 *  ตั้งชั้นข้างในให้เข้มกว่าได้ แต่ตั้งให้หลวมกว่าห้องที่ล็อกไว้ไม่มีผล
 *  เพราะคนที่มองไม่เห็นห้อง ก็ไม่มีทางเดินไปถึงชั้นข้างในอยู่แล้ว
 *
 *  ที่เก็บที่มองไม่เห็น = หายไปทั้งหมด ไม่ใช่ขึ้นว่า "ล็อก"
 *    · ล็อตที่อยู่ในนั้น และประวัติของล็อตนั้น
 *    · สารที่ทุกล็อตอยู่ในที่ที่มองไม่เห็น (สารที่มีล็อตอยู่ที่อื่นด้วยยังเห็น แต่เห็นเฉพาะล็อตที่อื่น)
 *    · รูปของสิ่งเหล่านั้น
 *  ตรวจที่หลังบ้านทุกคำสั่ง ไม่ได้พึ่งแค่หน้าจอ — คำสั่งที่อ้างถึงของที่มองไม่เห็น
 *  ได้คำตอบเดียวกับของที่ไม่มีอยู่จริง (NOT_FOUND) จะได้เดาไม่ออกว่ามีของซ่อนอยู่
 *
 *  ผู้ใช้ที่ไม่ใช่ admin ไม่รู้ระดับสิทธิ์ของตัวเอง: high_user ถูกส่งไปหน้าเว็บเป็น staff
 *  และไม่มีคำสั่งไหนส่งกฎการมองเห็นออกไป ยกเว้นให้ admin
 */

/** ค่าที่ตั้งเป็นกฎได้ (ค่าว่าง = ไม่จำกัด) */
var ACCESS_ROLES = ['viewer', 'staff', 'high_user', 'admin'];

/** ลำดับของสิทธิ์ — เลขน้อย = สูงกว่า · สิทธิ์ที่ไม่รู้จักถือว่าต่ำสุด (ปลอดภัยไว้ก่อน) */
function roleRank_(role) {
  var i = ROLES.indexOf(String(role || '').toLowerCase().trim());
  return i === -1 ? ROLES.length : i;
}

/** role สูงพอสำหรับ minRole ไหม */
function roleMeets_(role, minRole) {
  return roleRank_(role) <= roleRank_(minRole);
}

/** สิทธิ์ที่หน้าเว็บของผู้ใช้คนนั้นได้เห็น — high_user ต้องไม่รู้ว่าตัวเองต่างจาก staff */
function clientRole_(role) {
  var r = String(role || 'viewer').toLowerCase();
  return r === 'high_user' ? 'staff' : r;
}

/** อ่านค่ากฎจากชีต — ค่าแปลกที่พิมพ์มือลงชีตถือว่าเป็น admin (ซ่อนไว้ก่อนดีกว่าเผลอเปิด) */
function minRoleOf_(v) {
  var r = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
  if (!r) return '';
  return ACCESS_ROLES.indexOf(r) === -1 ? 'admin' : r;
}

/**
 * คำนวณว่าผู้ใช้คนนี้มองไม่เห็นที่เก็บไหนบ้าง
 * @param {string} role
 * @param {Array} places  [{PlaceID, ParentID, MinRole}, ...] — แถวจากชีตหรือจาก snapshot ก็ได้
 * @return {Object} { role, admin, hidden:{PlaceID:true}, hiddenCount }
 */
function accessScopeFor_(role, places) {
  var byId = {};
  places.forEach(function (p) { byId[String(p.PlaceID)] = p; });

  var memo = {};
  function isHidden(id) {
    if (memo.hasOwnProperty(id)) return memo[id];
    memo[id] = false;                         // กันวนไม่รู้จบถ้าข้อมูลพ่อ-ลูกเสีย
    var p = byId[id];
    if (!p) return false;
    var rule = minRoleOf_(p.MinRole);
    var h = (rule && !roleMeets_(role, rule)) ||
            (p.ParentID ? isHidden(String(p.ParentID)) : false);
    memo[id] = h;
    return h;
  }

  var hidden = {}, n = 0;
  Object.keys(byId).forEach(function (id) {
    if (isHidden(id)) { hidden[id] = true; n++; }
  });
  return { role: String(role || '').toLowerCase(), admin: String(role || '').toLowerCase() === 'admin',
           hidden: hidden, hiddenCount: n };
}

/** ขอบเขตของผู้ใช้จากตาราง Places ปัจจุบัน (ใช้ในคำสั่งที่แก้ข้อมูล) */
function accessScope_(ctx, places) {
  return accessScopeFor_(ctx.role, places || activePlaces_());
}

function placeHidden_(scope, placeId) {
  return !!(placeId && scope.hidden[String(placeId)]);
}

/** ล็อตที่ไม่มีที่เก็บ (ข้อมูลเก่าที่ยังไม่ผูกแผนผัง) ไม่มีกฎใดคุม — เห็นเหมือนเดิม */
function lotHidden_(scope, lot) {
  return placeHidden_(scope, lot && lot.PlaceID);
}

/**
 * สารที่ต้องซ่อน = มีล็อตอย่างน้อย 1 ล็อต และทุกล็อตอยู่ในที่ที่มองไม่เห็น
 * สารที่ยังไม่มีล็อตเลยไม่ได้อยู่ที่ไหน จึงไม่มีกฎใดคุม
 * @param {Array} lots  [{MaterialID, PlaceID}, ...]
 * @return {Object} { MaterialID: true }
 */
function hiddenMaterialIds_(scope, lots) {
  var seen = {}, shown = {};
  lots.forEach(function (l) {
    var m = String(l.MaterialID || '');
    if (!m) return;
    seen[m] = true;
    if (!lotHidden_(scope, l)) shown[m] = true;
  });
  var out = {};
  Object.keys(seen).forEach(function (m) { if (!shown[m]) out[m] = true; });
  return out;
}

/** ตอบเหมือนหาไม่พบทุกประการ — ข้อความต่างกันนิดเดียวก็พอให้เดาได้ว่ามีของซ่อนอยู่ */
function notFound_(what, id) {
  return new AppError('ไม่พบ' + what + ' ' + id, 'NOT_FOUND');
}

function assertPlaceVisible_(scope, placeId, what) {
  if (placeHidden_(scope, placeId)) throw notFound_(what || 'ที่เก็บ', placeId);
}

function assertLotVisible_(scope, lot, idForMsg) {
  if (lotHidden_(scope, lot)) throw notFound_('ล็อต', idForMsg || lot.LotID);
}

function assertMaterialVisible_(scope, materialId, lots) {
  if (scope.admin || !scope.hiddenCount) return;
  if (hiddenMaterialIds_(scope, lots || readTable_('LOTS'))[String(materialId)]) {
    throw notFound_('สาร', materialId);
  }
}


// ─────────────────────────────────────────────────────────────────────────────
//  ตั้งกฎ (admin เท่านั้น)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {Object} p { placeId, minRole }  minRole = '' เพื่อยกเลิกกฎ
 */
function placeSetAccess_(p, ctx) {
  var id = s_(p.placeId, 20);
  var want = String(p.minRole === undefined || p.minRole === null ? '' : p.minRole).trim().toLowerCase();
  if (want && ACCESS_ROLES.indexOf(want) === -1) {
    throw new AppError('ระดับไม่ถูกต้อง: "' + p.minRole + '" — เลือกได้ ทุกคน, staff, high_user หรือ admin', 'BAD_ROLE');
  }

  return withLock_(function () {
    var places = activePlaces_();
    var cur = places.filter(function (x) { return String(x.PlaceID) === id; })[0];
    if (!cur) throw new AppError('ไม่พบที่เก็บ ' + id, 'NOT_FOUND');

    var before = minRoleOf_(cur.MinRole);
    if (before === want) return { placeId: id, minRole: want, changed: false };

    updateRowById_('PLACES', 'PlaceID', id, { MinRole: want, UpdatedBy: ctx.email, UpdatedAt: new Date() });
    audit_(ctx.email, 'PLACE_ACCESS', 'Places', id, {
      name: String(cur.Name), path: placePath_(places, id).join(' › '),
      from: before || 'ทุกคน', to: want || 'ทุกคน'
    });
    return { placeId: id, minRole: want, changed: true };
  });
}


// ─────────────────────────────────────────────────────────────────────────────
//  snapshot ของแต่ละคน
// ─────────────────────────────────────────────────────────────────────────────

/**
 * รหัสขอบเขตแบบทึบ — ผูกกับเลขเวอร์ชันที่ส่งให้หน้าเว็บ
 * หน้าเว็บเก็บ snapshot ไว้ในเครื่องและใช้ซ้ำเมื่อเลขเวอร์ชันเท่าเดิม ถ้าเลขไม่ผูกกับขอบเขต
 * คนที่ล็อกอินต่อจากอีกคนบนเครื่องเดียวกัน หรือคนที่เพิ่งถูกลดสิทธิ์ จะเห็นข้อมูลชุดเก่า
 * เซ็นด้วย SESSION_SECRET เพื่อไม่ให้ไล่เดาย้อนได้ว่าที่เก็บไหนถูกซ่อน
 */
function scopeKey_(scope) {
  var ids = Object.keys(scope.hidden).sort().join(',');
  return signBody_('scope|' + (scope.admin ? 'A' : 'U') + '|' + ids).slice(0, 12);
}

function versionFor_(scope, version) {
  return String(version) + '.' + scopeKey_(scope);
}

/** เลขเวอร์ชันที่ผู้ใช้คนนี้ควรเห็น (คำสั่ง version / me) */
function versionForCtx_(ctx) {
  return versionFor_(accessScope_(ctx), getVersion_());
}

/**
 * ตัด snapshot ทั้งชุด (ที่ cache ไว้ใช้ร่วมกันทุกคน) ให้เหลือเฉพาะที่ผู้ใช้คนนี้เห็นได้
 * ไม่แก้ object เดิม เพราะเป็นตัวเดียวกับที่ cache ไว้
 */
function snapshotFor_(snap, ctx) {
  var pf = snap.places.fields;
  var iPid = pf.indexOf('PlaceID'), iPar = pf.indexOf('ParentID'), iMin = pf.indexOf('MinRole');
  var placeObjs = snap.places.rows.map(function (r) {
    return { PlaceID: r[iPid], ParentID: r[iPar], MinRole: iMin === -1 ? '' : r[iMin] };
  });
  var scope = accessScopeFor_(ctx.role, placeObjs);

  var out = {};
  Object.keys(snap).forEach(function (k) { out[k] = snap[k]; });
  out.version = versionFor_(scope, snap.version);

  // admin เห็นทุกอย่าง รวมถึงกฎ
  if (scope.admin) return out;

  // ── ที่เก็บ: ตัดแถวที่มองไม่เห็น และตัดคอลัมน์กฎออกเสมอ ─────────────────
  var keepCols = [];
  pf.forEach(function (f, i) { if (f !== 'MinRole') keepCols.push(i); });
  var placeRows = snap.places.rows
    .filter(function (r) { return !scope.hidden[String(r[iPid])]; })
    .map(function (r) { return keepCols.map(function (i) { return r[i]; }); });
  out.places = { fields: keepCols.map(function (i) { return pf[i]; }), rows: placeRows };

  // ── ล็อตและยอดคงเหลือ ───────────────────────────────────────────────────
  var lf = snap.lots.fields;
  var lPid = lf.indexOf('PlaceID'), lLot = lf.indexOf('LotID'), lMat = lf.indexOf('MaterialID');
  var lotObjs = snap.lots.rows.map(function (r) { return { PlaceID: r[lPid], MaterialID: r[lMat] }; });
  var hiddenMat = hiddenMaterialIds_(scope, lotObjs);
  var hiddenLot = {};
  var lotRows = snap.lots.rows.filter(function (r) {
    if (scope.hidden[String(r[lPid])]) { hiddenLot[String(r[lLot])] = true; return false; }
    return true;
  });
  out.lots = { fields: lf, rows: lotRows };

  var bal = {};
  Object.keys(snap.balances || {}).forEach(function (k) { if (!hiddenLot[k]) bal[k] = snap.balances[k]; });
  out.balances = bal;

  // ── สาร ─────────────────────────────────────────────────────────────────
  var mf = snap.materials.fields, mId = mf.indexOf('MaterialID');
  var matRows = snap.materials.rows.filter(function (r) { return !hiddenMat[String(r[mId])]; });
  out.materials = { fields: mf, rows: matRows };

  // ── รูป ─────────────────────────────────────────────────────────────────
  var phf = snap.photos.fields, phT = phf.indexOf('OwnerType'), phO = phf.indexOf('OwnerID');
  var photoRows = snap.photos.rows.filter(function (r) {
    var t = String(r[phT]), o = String(r[phO]);
    if (t === 'PLACE')    return !scope.hidden[o];
    if (t === 'LOT')      return !hiddenLot[o];
    if (t === 'MATERIAL') return !hiddenMat[o];
    return true;
  });
  out.photos = { fields: phf, rows: photoRows };

  // ── ตัวเลือกห้อง/ชั้น: ชื่อของที่ที่มองไม่เห็นก็ไม่ควรโผล่ในรายการให้เลือก ──
  out.settings = settingsFor_(snap.settings, snap.places, scope);

  // จำนวนรายการเคลื่อนไหวทั้งระบบบอกได้ว่ามีของซ่อนอยู่ — ไม่ส่งให้ใครนอกจาก admin
  out.counts = {
    materials: matRows.length,
    lots:      lotRows.length,
    places:    placeRows.length,
    photos:    photoRows.length
  };
  return out;
}

/** ตัดชื่อห้อง/ชั้นของที่ที่มองไม่เห็นออกจากรายการตัวเลือก Room / Shelf */
function settingsFor_(settings, placesTable, scope) {
  if (!settings || !scope.hiddenCount) return settings;
  var pf = placesTable.fields;
  var objs = placesTable.rows.map(function (r) {
    return { PlaceID: String(r[pf.indexOf('PlaceID')]), ParentID: String(r[pf.indexOf('ParentID')] || ''),
             Name: String(r[pf.indexOf('Name')]) };
  });
  var hideRoom = {}, hideShelf = {}, showRoom = {}, showShelf = {};
  objs.forEach(function (p) {
    var t = placeTextFor_(objs, p.PlaceID);
    var h = !!scope.hidden[p.PlaceID];
    if (!p.ParentID) (h ? hideRoom : showRoom)[t.Room.toLowerCase()] = true;
    if (t.Shelf) (h ? hideShelf : showShelf)[t.Shelf.toLowerCase()] = true;
  });
  var out = {};
  Object.keys(settings).forEach(function (type) {
    var list = settings[type];
    if (type === 'Room') {
      list = list.filter(function (v) { var k = String(v).toLowerCase(); return !hideRoom[k] || showRoom[k]; });
    } else if (type === 'Shelf') {
      list = list.filter(function (v) { var k = String(v).toLowerCase(); return !hideShelf[k] || showShelf[k]; });
    }
    out[type] = list;
  });
  return out;
}
