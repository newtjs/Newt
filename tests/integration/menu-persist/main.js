'use strict';

const { execFile } = require('node:child_process');
const { app, BrowserWindow, WebContentsView, Menu } = require('newt');

const XTEST_CLICK = process.env.XTEST_CLICK || '/tmp/opencode/xtest-click';
const results = [];
const clickCounts = {};
let lastParams = null;
let windowOrigin = { x: 0, y: 0 };

function check(name, ok, detail) {
  results.push(!!ok);
  console.log('[MENU] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function execClick(args) {
  return new Promise((resolve) => {
    execFile(XTEST_CLICK, args, (e, so, se) => resolve(String(so || se || '')));
  });
}
function onClick(label) {
  return (item) => {
    clickCounts[label] = (clickCounts[label] || 0) + 1;
    console.log('[MENU] CLICK label=' + label + ' checkedNode=' + item.checked + ' count=' + clickCounts[label]);
  };
}



const menu = Menu.buildFromTemplate([
  { label: 'Normal', click: onClick('Normal') },
  { label: 'Checkbox', type: 'checkbox', checked: false, click: onClick('Checkbox') },
  { label: 'Radio A', type: 'radio', checked: true, click: onClick('Radio A') },
  { label: 'Radio B', type: 'radio', checked: false, click: onClick('Radio B') }
]);


const ROW_OFFSET = { Normal: 15, Checkbox: 44, 'Radio A': 73, 'Radio B': 102 };

let activeWc = null;
async function rightClick() {
  if (activeWc) { try { await activeWc.focus(); } catch (e) {} }
  await sleep(250);



  await execClick(['Menu Persist Probe', '950', '650', '1']);
  await sleep(400);
  const prevParams = lastParams;
  const out = await execClick(['Menu Persist Probe', '400', '300', '3']);
  const m = out.match(/at=(\d+),(\d+) clicked=(\d+),(\d+)/);
  if (m) {
    windowOrigin = { x: Number(m[1]), y: Number(m[2]) };
  }



  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && lastParams === prevParams) await sleep(150);
}

async function clickItem(label) {
  const before = clickCounts[label] || 0;
  for (const adj of [0, -7, 7, -14, 14, -21, 21, -28, 28]) {
    await rightClick();
    if (!lastParams) continue;
    const dx = Math.round((lastParams.screenX + 100) - windowOrigin.x);
    const dy = Math.round((lastParams.screenY + ROW_OFFSET[label] + adj) - windowOrigin.y);
    await execClick(['Menu Persist Probe', String(dx), String(dy), '1']);
    const clickDeadline = Date.now() + 2000;
    while (Date.now() < clickDeadline && (clickCounts[label] || 0) !== before + 1) await sleep(150);
    if ((clickCounts[label] || 0) === before + 1) return true;
  }
  return false;
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1000, height: 700, title: 'Menu Persist Probe', frame: true });
  const view = new WebContentsView();
  view.setBounds({ x: 0, y: 0, width: 1000, height: 700 });
  view.webContents.on('context-menu', (_event, params) => {
    lastParams = params;
    menu.popup({ window: win, screenX: params.screenX, screenY: params.screenY });
  });
  activeWc = view.webContents;
  const attachP = win.contentView.addChildView(view).catch(() => {});
  win.loadFile('src/index.html');
  await attachP;
  await view.webContents.loadURL('http://127.0.0.1:' + (process.env.NAV_PORT || '18766') + '/normal.html').catch(() => {});
  await sleep(500);
  console.log('[MENU] READY');

  const checkbox = menu.items[1];
  const radioA = menu.items[2];
  const radioB = menu.items[3];

  check('initial state', checkbox.checked === false && radioA.checked === true && radioB.checked === false,
    'cb=' + checkbox.checked + ' A=' + radioA.checked + ' B=' + radioB.checked);

  let ok = await clickItem('Checkbox');
  check('checkbox mark fires once + syncs', ok && checkbox.checked === true,
    'fired=' + ok + ' checked=' + checkbox.checked + ' count=' + clickCounts.Checkbox);

  await rightClick();
  check('checkbox persists after reopen', checkbox.checked === true, 'checked=' + checkbox.checked);
  await sleep(300);



  ok = await clickItem('Checkbox');
  check('checkbox unmark on second click', ok && checkbox.checked === false,
    'fired=' + ok + ' checked=' + checkbox.checked + ' count=' + clickCounts.Checkbox);

  ok = await clickItem('Radio B');
  check('radio B selects + exclusivity', ok && radioB.checked === true && radioA.checked === false,
    'fired=' + ok + ' A=' + radioA.checked + ' B=' + radioB.checked);

  await rightClick();
  check('radio persists after reopen', radioB.checked === true && radioA.checked === false,
    'A=' + radioA.checked + ' B=' + radioB.checked);
  await sleep(300);


  checkbox.checked = true;
  radioA.checked = true;
  radioB.checked = false;
  await rightClick();
  check('programmatic checked reflected in state', checkbox.checked === true && radioA.checked === true && radioB.checked === false,
    'cb=' + checkbox.checked + ' A=' + radioA.checked + ' B=' + radioB.checked);
  await sleep(300);

  const normalBefore = clickCounts.Normal || 0;
  ok = await clickItem('Normal');
  check('normal item still fires once', ok && (clickCounts.Normal || 0) === normalBefore + 1,
    'delta=' + ((clickCounts.Normal || 0) - normalBefore));

  const passed = results.filter(Boolean).length;
  console.log('[MENU] SUMMARY ' + passed + '/' + results.length + ' PASS');
  console.log('[MENU] DONE');
  app.quit();
}).catch((e) => console.error('[MENU] FATAL ' + e + '\n' + (e.stack || '')));
