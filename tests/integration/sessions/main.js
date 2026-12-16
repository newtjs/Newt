'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, WebContentsView, session } = require('newt');

const BASE = 'http://127.0.0.1:' + (process.env.NAV_PORT || '18766');
const MODE = process.env.SESSION_MODE || 'write';
const results = [];
function check(name, ok, detail) {
  results.push(!!ok);
  console.log('[SESS] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
async function loadAndWait(wc, url) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const done = new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('loadAndWait timeout: ' + url)), 45000);
      wc.once('did-finish-load', () => { clearTimeout(t); res(); });
    });
    await wc.loadURL(url).catch(() => {});
    try { await done; await sleep(300); return; } catch (e) { if (attempt === 1) throw e; }
  }
}
const SET_CODE = (tag) => `
  document.cookie = "probe=${tag}; path=/; max-age=3600";
  localStorage.setItem("probe", "${tag}");
  new Promise((resolve, reject) => {
    const rq = window.indexedDB.open("probe-db", 1);
    rq.onupgradeneeded = (e) => { e.target.result.createObjectStore("s"); };
    rq.onerror = () => reject(String(rq.error));
    rq.onsuccess = (e) => {
      const db = e.target.result;
      const tx = db.transaction("s", "readwrite");
      tx.objectStore("s").put("${tag}", "k");
      tx.oncomplete = () => resolve("set-ok");
      tx.onerror = () => reject(String(tx.error));
    };
  })`;
const GET_CODE = `Promise.all([
  document.cookie,
  localStorage.getItem("probe"),
  new Promise((resolve) => {
    const rq = window.indexedDB.open("probe-db", 1);
    rq.onerror = () => resolve(null);
    rq.onsuccess = (e) => {
      try {
        const db = e.target.result;
        const tx = db.transaction("s", "readonly");
        const gr = tx.objectStore("s").get("k");
        gr.onsuccess = () => resolve(gr.result || null);
        gr.onerror = () => resolve(null);
      } catch (err) { resolve(null); }
    };
  })
]).then(([c, l, i]) => ({ cookie: c, local: l, idb: i }))`;

app.whenReady().then(async () => {

  check('defaultSession identity', session.defaultSession.partition === '' && session.defaultSession.userContextId === 0,
    'partition=' + JSON.stringify(session.defaultSession.partition) + ' id=' + session.defaultSession.userContextId);
  const work = session.fromPartition('persist:work');
  const workAgain = session.fromPartition('persist:work');
  const other = session.fromPartition('persist:other');
  const temp1 = session.fromPartition('temp:tab1');
  const temp2 = session.fromPartition('temp:tab2');
  check('same partition same instance', workAgain === work, '');
  check('persistent ids deterministic', work.userContextId === 100000 && other.userContextId === 100001,
    'work=' + work.userContextId + ' other=' + other.userContextId);
  check('temp partitions distinct ids', temp1 !== temp2 && temp1.userContextId !== temp2.userContextId &&
    temp1.userContextId >= 1000000000 && temp2.userContextId >= 1000000000 &&
    temp1.userContextId < 2000000000 && temp2.userContextId < 2000000000,
    't1=' + temp1.userContextId + ' t2=' + temp2.userContextId);
  const invalid = ['', 'foo', 'persist:', 'temp:', 'persist:has space', 'persist:bad/name', 'unknown:x', 42, null];
  let invalidOk = true;
  for (const bad of invalid) {
    try { session.fromPartition(bad); invalidOk = false; } catch (e) { }
  }
  check('invalid partitions rejected', invalidOk, '');
  const regFile = path.join(app.getPath('userData'), 'sessions.json');
  let regOk = false;
  try {
    const parsed = JSON.parse(fs.readFileSync(regFile, 'utf8'));
    regOk = parsed.work === 100000 && parsed.other === 100001;
  } catch (e) {}
  check('registry persisted under userData', regOk, regFile);

  let fakeSessionThrew = false;
  try { new WebContentsView({ session: {} }); } catch (e) { fakeSessionThrew = e instanceof TypeError; }
  check('WebContentsView rejects fake session', fakeSessionThrew, '');

  const win = new BrowserWindow({ width: 900, height: 640, title: 'Sessions Probe', frame: true });
  win.loadFile('src/index.html');

  async function makeView(sess, tag) {
    const v = new WebContentsView(sess ? { session: sess } : {});
    v.setBounds({ x: 0, y: 0, width: 450, height: 320 });
    await win.contentView.addChildView(v).catch(() => {});
    await loadAndWait(v.webContents, BASE + '/storage.html');
    return v;
  }

  const tags = {
    def: 'A-default', work: 'C-700001', other: 'D-other', temp: 'T-temp'
  };

  if (MODE === 'write') {
    const vDef = await makeView(null, tags.def);
    const vWorkA = await makeView(work, 'W-first');
    const vWorkB = await makeView(work, tags.work);
    const vOther = await makeView(other, tags.other);
    const vTemp = await makeView(temp1, tags.temp);

    check('wc.session identity',
      vDef.webContents.session === session.defaultSession &&
      vWorkA.webContents.session === work && vTemp.webContents.session === temp1, '');

    for (const [v, tag] of [[vDef, tags.def], [vWorkA, 'W-first'], [vWorkB, tags.work], [vOther, tags.other], [vTemp, tags.temp]]) {
      await v.webContents.executeJavaScript(SET_CODE(tag));
    }
    await sleep(600);

    const gDef = await vDef.webContents.executeJavaScript(GET_CODE);
    const gWorkA = await vWorkA.webContents.executeJavaScript(GET_CODE);
    const gWorkB = await vWorkB.webContents.executeJavaScript(GET_CODE);
    const gOther = await vOther.webContents.executeJavaScript(GET_CODE);
    const gTemp = await vTemp.webContents.executeJavaScript(GET_CODE);
    check('isolation default vs partitions',
      gDef.local === tags.def && gOther.local === tags.other && gTemp.local === tags.temp,
      JSON.stringify({ gDef, gOther, gTemp }));
    check('sharing within same partition', gWorkA.local === tags.work && gWorkB.local === tags.work &&
      gWorkA.idb === tags.work && gWorkB.idb === tags.work,
      JSON.stringify({ gWorkA, gWorkB }));
    check('cookies isolated + shared', /probe=A-default/.test(gDef.cookie) &&
      /probe=C-700001/.test(gWorkA.cookie) && /probe=C-700001/.test(gWorkB.cookie) &&
      /probe=D-other/.test(gOther.cookie), '');


    const exp = Math.floor(Date.now() / 1000) + 3600;
    const setOk = await work.cookies.set({
      url: BASE + '/storage.html', name: 'api', value: 'uno', expirationDate: exp
    });
    const got = await work.cookies.get({ name: 'api' });
    const gotDef = await session.defaultSession.cookies.get({ name: 'api' });
    check('cookies.set/get scoped',
      setOk === true && got.length === 1 && got[0].value === 'uno' &&
      typeof got[0].expirationDate === 'number' && Math.abs(got[0].expirationDate - exp) < 120 &&
      gotDef.length === 0,
      JSON.stringify(got));
    await work.cookies.set({ url: BASE + '/storage.html', name: 'api', value: 'dos' });
    const got2 = await work.cookies.get({ name: 'api' });
    check('cookies.set modifies', got2.length === 1 && got2[0].value === 'dos', JSON.stringify(got2));
    const removed = await work.cookies.remove({ url: BASE + '/storage.html', name: 'api' });
    const removedAgain = await work.cookies.remove({ url: BASE + '/storage.html', name: 'api' });
    const got3 = await work.cookies.get({ name: 'api' });
    check('cookies.remove', removed === true && removedAgain === false && got3.length === 0,
      'removed=' + removed + '/' + removedAgain);
    await work.cookies.set({
      url: BASE + '/storage.html', name: 'persist-api', value: 'kept', expirationDate: exp
    });
    let setInvalid = false;
    try { await work.cookies.set({ name: 'x' }); } catch (e) { setInvalid = e instanceof TypeError; }
    check('cookies.set validates url', setInvalid, '');


    await vWorkB.destroy();
    const vWorkC = await makeView(work, 'recreated');
    const gWorkC = await vWorkC.webContents.executeJavaScript(GET_CODE);
    check('destroy+recreate same session keeps data', gWorkC.local === tags.work,
      JSON.stringify(gWorkC));

    const passed = results.filter(Boolean).length;
    console.log('[SESS] SUMMARY ' + passed + '/' + results.length + ' PASS');
    console.log('[SESS] DONE mode=write');
    if (process.env.SESSION_END === 'quit') {
      app.quit();
    } else {
      await win.close();
    }
    return;
  }


  const vDef = await makeView(null, 'x');
  const vWork = await makeView(session.fromPartition('persist:work'), 'x');
  const vOther = await makeView(session.fromPartition('persist:other'), 'x');
  const vTemp = await makeView(session.fromPartition('temp:tab1'), 'x');
  const gDef = await vDef.webContents.executeJavaScript(GET_CODE);
  const gWork = await vWork.webContents.executeJavaScript(GET_CODE);
  const gOther = await vOther.webContents.executeJavaScript(GET_CODE);
  const gTemp = await vTemp.webContents.executeJavaScript(GET_CODE);
  check('persisted default data', gDef.local === tags.def && gDef.idb === tags.def && /probe=A-default/.test(gDef.cookie),
    JSON.stringify(gDef));
  check('persisted work data (shared id)', gWork.local === tags.work && gWork.idb === tags.work && /probe=C-700001/.test(gWork.cookie),
    JSON.stringify(gWork));
  check('persisted other data', gOther.local === tags.other && gOther.idb === tags.other, JSON.stringify(gOther));
  check('temp partition fresh after restart', gTemp.local === null && gTemp.idb === null && gTemp.cookie === '',
    JSON.stringify(gTemp));
  const apiCookie = await session.fromPartition('persist:work').cookies.get({ name: 'persist-api' });
  check('cookies API persists across restart', apiCookie.length === 1 && apiCookie[0].value === 'kept',
    JSON.stringify(apiCookie));

  const passed = results.filter(Boolean).length;
  console.log('[SESS] SUMMARY ' + passed + '/' + results.length + ' PASS');
  console.log('[SESS] DONE mode=read');
  app.quit();
}).catch((e) => { console.error('[SESS] FATAL ' + e + '\n' + (e.stack || '')); try { app.quit(); } catch (_) {} });
