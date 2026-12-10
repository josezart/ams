// Componentes de interface: elementos, modal, formulários, tabelas, abas.
import { store, upsert, remove, all, patch, saveDraft, clearDraft } from './store.js';
import { FIELDS, ENTITIES, DEFAULTS, PRODUCTS, QUARTERS, FAMILIES } from './schema.js';
import { fmt, norm, today } from './util.js';
import { D } from './domain.js';

const PROPS = new Set(['value', 'checked', 'selected', 'disabled', 'multiple', 'indeterminate']);
export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs)
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'html') el.innerHTML = v;
      else if (PROPS.has(k)) el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  append(el, kids);
  return el;
}
export function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.appendChild(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ---------- Toast ----------
export function toast(msg, kind = 'ok') {
  let box = document.getElementById('toasts');
  if (!box) document.body.append((box = h('div', { id: 'toasts' })));
  const t = h('div', { class: `toast ${kind}` }, msg);
  box.append(t);
  setTimeout(() => t.classList.add('out'), 3200);
  setTimeout(() => t.remove(), 3700);
}

// ---------- Modal ----------
const modalStack = [];
// guard = { dirty: () => bool }: ao fechar por Esc, ✕, clique fora ou Cancelar com algo preenchido, pede confirmação.
export function modal(title, body, { actions = [], wide = false, onClose, guard } = {}) {
  const close = () => {
    back.remove();
    const i = modalStack.indexOf(back);
    if (i >= 0) modalStack.splice(i, 1);
    document.removeEventListener('keydown', onKey);
    onClose && onClose();
  };
  let asking = false;
  const tryClose = async () => {
    if (guard && guard.dirty()) {
      if (asking) return;
      asking = true;
      const ok = await confirmBox('Fechar sem salvar? O que foi preenchido neste formulário será descartado.', 'Descartar');
      asking = false;
      if (!ok) return;
      guard.onDiscard && guard.onDiscard();
    }
    close();
  };
  // Só o modal de cima responde ao Esc (evita fechar o formulário junto com a confirmação).
  const onKey = (e) => { if (e.key === 'Escape' && modalStack[modalStack.length - 1] === back) { e.preventDefault(); tryClose(); } };
  const back = h('div', { class: 'modal-back', onmousedown: (e) => e.target === back && tryClose() },
    h('div', { class: 'modal' + (wide ? ' wide' : '') },
      h('div', { class: 'modal-head' }, h('h3', null, title), h('button', { class: 'icon-btn', title: 'Fechar', onclick: tryClose }, '✕')),
      h('div', { class: 'modal-body' }, body),
      actions.length ? h('div', { class: 'modal-foot' }, actions.map((a) => h('button', { class: 'btn ' + (a.kind || ''), onclick: () => a.onClick(a.guarded ? tryClose : close) }, a.label))) : null,
    ),
  );
  document.addEventListener('keydown', onKey);
  document.body.append(back);
  modalStack.push(back);
  const first = back.querySelector('input:not([type=checkbox]):not([type=hidden]),textarea,select:not(.hidden-select)');
  first && setTimeout(() => first.focus(), 30);
  return close;
}

// Liga um formulário à proteção contra perda: confirmação ao fechar + rascunho cifrado salvo enquanto digita.
// kind = 'form' (openForm) ou 'quickLog'. Devolve o guard para o modal e a função que limpa o rascunho.
export function formGuard(f, root, draftInfo) {
  const snap = () => JSON.stringify(f.read());
  let initial = null;
  setTimeout(() => { initial = snap(); }, 0);
  const dirty = () => initial !== null && snap() !== initial;
  const onEdit = () => { if (dirty()) saveDraft({ ...draftInfo, values: f.read() }); };
  root.addEventListener('input', onEdit);
  root.addEventListener('change', onEdit);
  return { dirty, onDiscard: clearDraft, done: clearDraft };
}

export function confirmBox(msg, okLabel = 'Confirmar') {
  return new Promise((res) => {
    modal('Confirmar', h('p', null, msg), {
      actions: [
        { label: 'Cancelar', onClick: (c) => (c(), res(false)) },
        { label: okLabel, kind: 'danger', onClick: (c) => (res(true), c()) },
      ],
      onClose: () => res(false), // Esc, ✕ ou clique fora = cancelar
    });
  });
}

// ---------- Google Agenda (sem integração: abre o evento já preenchido) ----------
// date = 'aaaa-mm-dd'; começa às 09:00 do fuso do navegador (ajustável na tela do Google antes de salvar).
export function calendarUrl({ title, date, minutes = 60, details = '' }) {
  const pad = (n) => String(n).padStart(2, '0');
  const [y, m, d] = String(date).split('-').map(Number);
  const start = new Date(y, m - 1, d, 9, 0);
  const end = new Date(start.getTime() + Math.max(15, Number(minutes) || 60) * 60000);
  const fmtD = (x) => `${x.getFullYear()}${pad(x.getMonth() + 1)}${pad(x.getDate())}T${pad(x.getHours())}${pad(x.getMinutes())}00`;
  const q = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${fmtD(start)}/${fmtD(end)}`, details, ctz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/Sao_Paulo' });
  return 'https://calendar.google.com/calendar/render?' + q.toString();
}

// ---------- Badges ----------
export const badge = (text, cls = '') => h('span', { class: 'badge ' + cls }, text);
export function healthBadge(st) {
  if (st.heat) {
    const lbl = { hot: 'Quente', warm: 'Morna', cold: 'Fria' }[st.heat];
    return h('span', { class: 'heat ' + st.heat, title: (st.heatReasons.length ? st.heatReasons.map((r) => '• ' + r).join('\n') : 'Sem sinais ainda') + (st.target ? '\n★ Alvo do trimestre (com cadência)' : '\nFora do alvo: sem cadência nem cobranças de rotina') }, st.target ? '★ ' : '', lbl);
  }
  if (st.level === 'na') return badge(st.reactive ? 'reativo' : '—', 'muted');
  return h('span', { class: 'health ' + st.level, title: st.reasons.map((r) => '• ' + r.t).join('\n') || 'Tudo em dia' }, h('b', null, st.score), ' ', { ok: 'Saudável', warn: 'Atenção', risk: 'Risco' }[st.level]);
}
const STAGE_CLS = (s) => (s === '✓ No Salesforce' ? 'ok' : s === 'Descartado' ? 'risk' : s === 'Pausado' ? 'muted' : s && s.startsWith('6') ? 'accent' : 'info');
export const stageBadge = (s) => badge(s || '—', STAGE_CLS(s));
export function engagementDots(n) {
  n = Number(n) || 0;
  return h('span', { class: 'dots', title: `Engajamento ${n}/5` }, [1, 2, 3, 4, 5].map((i) => h('i', { class: i <= n ? 'on' : '' })));
}
// Cor da barra de meta: Renewals < 70% vermelho, 70–85% amarelo, ≥ 85% verde;
// New Business < 70% vermelho, 70–90% amarelo, ≥ 90% verde. Total segue a régua de Renewals.
const QUOTA_BANDS = { rr: [70, 85], nb: [70, 90], total: [70, 85] };
export function quotaLevel(kind, pct) {
  if (pct == null) return '';
  const [warn, ok] = QUOTA_BANDS[kind] || QUOTA_BANDS.rr;
  return pct >= ok ? 'lvl-ok' : pct >= warn ? 'lvl-warn' : 'lvl-risk';
}
export function dueBadge(date) {
  if (!date) return null;
  const d = date < today() ? 'risk' : date === today() ? 'warn' : 'muted';
  return badge(fmt.rel(date), d);
}

// ---------- Abas ----------
export function tabs(items, active, onChange) {
  return h('div', { class: 'tabs' }, items.map(([k, label, count]) => h('button', { class: 'tab' + (k === active ? ' on' : ''), onclick: () => onChange(k) }, label, count != null ? h('span', { class: 'count' }, count) : null)));
}

// ---------- Tabela ----------
export function table(rows, cols, { onRow, empty = 'Nada por aqui ainda.', search = false, sort, pageSize = 0 } = {}) {
  let q = '';
  let sortKey = sort?.key ?? null;
  let sortDir = sort?.dir ?? 1;
  const wrap = h('div', { class: 'table-wrap' });
  const body = h('div');
  const draw = () => {
    let list = rows;
    if (q) {
      const nq = norm(q);
      list = list.filter((r) => norm(cols.map((c) => (c.text ? c.text(r) : c.sort ? c.sort(r) : r[c.key])).join(' ')).includes(nq));
    }
    if (sortKey != null) {
      const col = cols.find((c) => (c.key || c.label) === sortKey);
      const val = col.sort || ((r) => r[col.key]);
      list = [...list].sort((a, b) => {
        const x = val(a) ?? '';
        const y = val(b) ?? '';
        return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR', { numeric: true })) * sortDir;
      });
    }
    body.innerHTML = '';
    if (!list.length) return body.append(h('div', { class: 'empty' }, empty));
    const t = h('table', { class: 'tbl' },
      h('thead', null, h('tr', null, cols.map((c) => {
        const k = c.key || c.label;
        return h('th', { class: (c.cls || '') + (c.nosort ? '' : ' sortable'), onclick: c.nosort ? null : () => { sortDir = sortKey === k ? -sortDir : 1; sortKey = k; draw(); } }, c.label, sortKey === k ? (sortDir > 0 ? ' ▲' : ' ▼') : '');
      }))),
      h('tbody', null, list.map((r) => h('tr', { class: onRow ? 'click' : '', onclick: onRow ? (e) => !e.target.closest('button,a,input,select') && onRow(r) : null },
        cols.map((c) => { const v = c.render ? c.render(r) : r[c.key]; return h('td', { class: c.cls || '' }, v ?? '—'); })))),
    );
    body.append(t);
  };
  if (search) wrap.append(h('input', { class: 'search', placeholder: 'Filtrar…', oninput: (e) => { q = e.target.value; draw(); } }));
  wrap.append(body);
  draw();
  return wrap;
}

// ---------- Formulários ----------
function divisionsToText(divs = []) {
  return divs.map((d) => [d.name, ...(d.subs || []).map((s) => '  - ' + s)].join('\n')).join('\n');
}
function textToDivisions(txt) {
  const out = [];
  txt.split('\n').forEach((line) => {
    if (!line.trim()) return;
    if (/^\s+|^-/.test(line) && out.length) out[out.length - 1].subs.push(line.replace(/^\s*-?\s*/, '').trim());
    else out.push({ name: line.trim(), subs: [] });
  });
  return out;
}
export function accLabel(a) {
  const p = a.parentId && all('accounts').find((x) => x.id === a.parentId);
  return p ? `${p.name} › ${a.name}` : a.name;
}
export function accountOptions() {
  return [...all('accounts')].map((a) => ({ ...a, label: accLabel(a) })).sort((a, b) => String(a.label || '').localeCompare(String(b.label || ''), 'pt-BR'));
}
export function unitLabel(u) {
  const units = all('units');
  const parts = [u.name];
  let p = u.parentUnitId && units.find((x) => x.id === u.parentUnitId);
  let guard = 0;
  while (p && guard++ < 8) {
    parts.unshift(p.name);
    p = p.parentUnitId && units.find((x) => x.id === p.parentUnitId);
  }
  return parts.join(' › ');
}

export function buildForm(entity, rec) {
  const fields = FIELDS[entity];
  const inputs = {};
  const form = h('form', { class: 'form-grid', onsubmit: (e) => e.preventDefault() });
  const lists = h('div', { style: { display: 'none' } });
  const contactSelects = [];
  const prospectSelects = [];
  const unitSelects = [];

  const getAcc = () => (inputs.accountId ? inputs.accountId.value : entity === 'accounts' ? (inputs.parentId ? inputs.parentId.value : rec.parentId) : rec.accountId);
  const fillContacts = (sel, multi, value) => {
    const accId = getAcc();
    const fam = new Set([accId]);
    all('accounts').forEach((a) => (a.parentId === accId || a.id === all('accounts').find((x) => x.id === accId)?.parentId) && fam.add(a.id));
    const list = all('contacts').filter((c) => !accId || fam.has(c.accountId)).sort((a, b) => (a.name || '').localeCompare(b.name, 'pt-BR'));
    sel.innerHTML = '';
    if (!multi) sel.append(h('option', { value: '' }, '—'));
    list.forEach((c) => sel.append(h('option', { value: c.id, selected: multi ? (value || []).includes(c.id) : value === c.id, 'data-name': c.name || '', 'data-title': c.title || '' }, c.name + (c.title ? ` · ${c.title}` : ''))));
    sel._refresh && sel._refresh();
  };
  const familyIdsOf = (accId) => {
    const ids = new Set([accId]);
    all('accounts').forEach((a) => a.parentId === accId && ids.add(a.id));
    return ids;
  };
  const fillProspects = (sel, value) => {
    const accId = getAcc();
    sel.innerHTML = '';
    sel.append(h('option', { value: '' }, '—'));
    all('prospects').filter((o) => !accId || familyIdsOf(accId).has(o.accountId)).forEach((o) => sel.append(h('option', { value: o.id, selected: value === o.id }, o.title)));
  };
  const fillUnits = (sel, value) => {
    const accId = getAcc();
    sel.innerHTML = '';
    sel.append(h('option', { value: '' }, '—'));
    if (entity === 'accounts' && !accId) return;
    all('units').filter((u) => (!accId || (entity === 'accounts' ? u.accountId === accId : familyIdsOf(accId).has(u.accountId))) && u.id !== rec.id).map((u) => ({ u, l: unitLabel(u) })).sort((a, b) => a.l.localeCompare(b.l, 'pt-BR'))
      .forEach(({ u, l }) => sel.append(h('option', { value: u.id, selected: value === u.id }, l)));
  };

  for (const f of fields) {
    if (f.type === 'section') {
      form.append(h('div', { class: 'form-section' }, f.label));
      continue;
    }
    const v = rec[f.key];
    let input;
    const id = 'f_' + f.key;
    switch (f.type) {
      case 'textarea':
        input = h('textarea', { id, rows: 3 }, v ?? '');
        break;
      case 'divisions':
        input = h('textarea', { id, rows: 5, placeholder: 'Divisão A\n  - Subdivisão A1\nDivisão B' }, divisionsToText(v));
        break;
      case 'select':
        input = h('select', { id }, h('option', { value: '' }, '—'), f.options.map((o) => h('option', { value: o, selected: v === o }, o)));
        break;
      case 'check':
        input = h('input', { id, type: 'checkbox', checked: !!v });
        break;
      case 'rating':
        input = h('select', { id }, [1, 2, 3, 4, 5].map((n) => h('option', { value: n, selected: Number(v) === n }, `${n} — ${['frio', 'pouco', 'neutro', 'engajado', 'muito engajado'][n - 1]}`)));
        break;
      case 'account':
        input = h('select', { id }, h('option', { value: '' }, '—'), accountOptions().map((a) => h('option', { value: a.id, selected: v === a.id }, a.label)));
        input.addEventListener('change', () => {
          contactSelects.forEach(([s, m]) => fillContacts(s, m, m ? [...s.selectedOptions].map((o) => o.value) : s.value));
          prospectSelects.forEach((s) => fillProspects(s, s.value));
          unitSelects.forEach((s) => fillUnits(s, s.value));
        });
        break;
      case 'parent':
        input = h('select', { id }, h('option', { value: '' }, '— (conta principal)'), accountOptions().filter((a) => a.id !== rec.id && !a.parentId).map((a) => h('option', { value: a.id, selected: v === a.id }, a.name)));
        input.addEventListener('change', () => unitSelects.forEach((s) => fillUnits(s, s.value)));
        break;
      case 'unit':
        input = h('select', { id });
        unitSelects.push(input);
        break;
      case 'prospect':
        input = h('select', { id });
        prospectSelects.push(input);
        break;
      case 'period':
        input = h('select', { id }, h('option', { value: '' }, '—'), QUARTERS.map((q) => h('option', { value: q, selected: v === q }, q.replace('FY20', 'FY').replace('-T', ' · Q'))));
        break;
      case 'contact':
        input = h('select', { id });
        contactSelects.push([input, false]);
        break;
      case 'contacts': {
        // Guarda os ids num <select multiple> escondido; na tela, chips + busca por nome/cargo.
        input = h('select', { id, multiple: true, class: 'hidden-select', style: { display: 'none' } });
        contactSelects.push([input, true]);
        const sel = input;
        const chips = h('span', { class: 'chips' });
        const entry = h('input', { type: 'text', placeholder: 'buscar contato pelo nome ou cargo…', autocomplete: 'off' });
        const drop = h('div', { class: 'picker-list' });
        let hi = 0;
        const opts = () => [...sel.options];
        const renderChips = () => {
          chips.innerHTML = '';
          opts().filter((o) => o.selected).forEach((o) => chips.append(h('span', { class: 'chip' }, o.dataset.name || o.textContent,
            h('button', { type: 'button', title: 'Remover', onclick: () => { o.selected = false; refresh(); sel.dispatchEvent(new Event('change', { bubbles: true })); entry.focus(); } }, '×'))));
          entry.placeholder = opts().some((o) => o.selected) ? 'adicionar outro…' : 'buscar contato pelo nome ou cargo…';
        };
        const matches = () => {
          const q = norm(entry.value.trim());
          return opts().filter((o) => !o.selected && (!q || norm(o.textContent).includes(q))).slice(0, 8);
        };
        const pick = (o) => { o.selected = true; entry.value = ''; hi = 0; refresh(); sel.dispatchEvent(new Event('change', { bubbles: true })); entry.focus(); };
        const renderDrop = () => {
          const m = matches();
          drop.innerHTML = '';
          if (hi >= m.length) hi = Math.max(0, m.length - 1);
          m.forEach((o, i) => drop.append(h('div', { class: 'picker-item' + (i === hi ? ' hi' : ''), onmousedown: (e) => { e.preventDefault(); pick(o); } },
            h('b', null, o.dataset.name || o.textContent), o.dataset.title ? h('small', { class: 'muted' }, ' · ' + o.dataset.title) : null)));
          const name = entry.value.trim();
          if (name && !m.length) drop.append(h('div', { class: 'picker-item new', onmousedown: (e) => { e.preventDefault(); newContact(name); } }, `＋ Cadastrar “${name}” como contato`));
          else if (!opts().length) drop.append(h('div', { class: 'picker-item muted' }, 'Escolha a conta para ver os contatos'));
          drop.classList.toggle('open', document.activeElement === entry && drop.children.length > 0);
        };
        const newContact = (name) => {
          const accId = getAcc();
          openForm('contacts', { accountId: accId || '', name }, { onSaved: (c) => {
            fillContacts(sel, true, [...opts().filter((o) => o.selected).map((o) => o.value), c.id]);
            entry.value = '';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
          } });
        };
        const refresh = () => { renderChips(); renderDrop(); };
        sel._refresh = refresh;
        entry.addEventListener('focus', renderDrop);
        entry.addEventListener('blur', () => setTimeout(() => drop.classList.remove('open'), 120));
        entry.addEventListener('input', () => { hi = 0; renderDrop(); });
        entry.addEventListener('keydown', (e) => {
          const m = matches();
          if (e.key === 'ArrowDown') { e.preventDefault(); hi = Math.min(hi + 1, m.length - 1); renderDrop(); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); hi = Math.max(hi - 1, 0); renderDrop(); }
          else if (e.key === 'Enter') { e.preventDefault(); if (m[hi]) pick(m[hi]); else if (entry.value.trim()) newContact(entry.value.trim()); }
          else if (e.key === 'Backspace' && !entry.value) { const last = opts().filter((o) => o.selected).pop(); if (last) { last.selected = false; refresh(); } }
          else if (e.key === 'Escape' && drop.classList.contains('open')) { e.stopPropagation(); drop.classList.remove('open'); }
        });
        input._widget = h('div', { class: 'picker-wrap' }, h('div', { class: 'multi-products', onclick: (e) => e.target === e.currentTarget && entry.focus() }, chips, entry), drop);
        input._entry = entry;
        break;
      }
      case 'team': {
        input = h('input', { id, type: 'text', value: v ?? '', list: 'dl_team' });
        if (!lists.querySelector('#dl_team')) lists.append(h('datalist', { id: 'dl_team' }, (store.db.settings.team || []).map((t) => h('option', { value: t.name }, t.role))));
        break;
      }
      case 'products': {
        // Vários produtos: chips + campo com sugestões (famílias primeiro, depois a tabela de preços).
        // Guarda como texto separado por vírgula, compatível com a matriz de whitespace e registros antigos.
        input = h('input', { id, type: 'hidden', value: v ?? '' });
        const items = String(v ?? '').split(/\s*[,;]\s*|\s+\+\s+|\n+/).map((x) => x.trim()).filter(Boolean);
        const chips = h('span', { class: 'chips' });
        const entry = h('input', { type: 'text', list: 'dl_products_multi', placeholder: items.length ? 'adicionar outro…' : D.productsExample });
        if (!lists.querySelector('#dl_products_multi'))
          lists.append(h('datalist', { id: 'dl_products_multi' }, FAMILIES.map((fm) => h('option', { value: fm.label }, 'Família · ' + fm.group)), PRODUCTS.map((p) => h('option', { value: p }))));
        const sync = () => {
          input.value = items.join(', ');
          chips.innerHTML = '';
          items.forEach((it, i) => chips.append(h('span', { class: 'chip' }, it, h('button', { type: 'button', title: 'Remover', onclick: () => { items.splice(i, 1); sync(); entry.focus(); } }, '×'))));
          entry.placeholder = items.length ? 'adicionar outro…' : D.productsExample;
        };
        const add = () => {
          entry.value.split(/\s*[,;]\s*/).map((x) => x.trim()).filter(Boolean).forEach((x) => { if (!items.some((it) => norm(it) === norm(x))) items.push(x); });
          entry.value = '';
          sync();
        };
        entry.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ',' || e.key === ';') { e.preventDefault(); add(); }
          else if (e.key === 'Backspace' && !entry.value && items.length) { items.pop(); sync(); }
        });
        // Escolher uma opção da lista de sugestões adiciona direto
        entry.addEventListener('input', (e) => { if (e.inputType === 'insertReplacementText' || !e.inputType) add(); });
        entry.addEventListener('blur', add);
        sync();
        input._widget = h('div', { class: 'multi-products', onclick: (e) => e.target === e.currentTarget && entry.focus() }, chips, entry);
        input._entry = entry;
        break;
      }
      case 'money':
      case 'number':
        input = h('input', { id, type: 'number', step: f.step || (f.type === 'money' ? '0.01' : '1'), value: v ?? '' });
        break;
      default:
        input = h('input', { id, type: { date: 'date', url: 'url', email: 'email' }[f.type] || 'text', value: v ?? '' });
    }
    if (f.datalist === 'products') {
      input.setAttribute('list', 'dl_products');
      if (!lists.querySelector('#dl_products')) lists.append(h('datalist', { id: 'dl_products' }, PRODUCTS.map((p) => h('option', { value: p }))));
    }
    if (f.required) input.required = true;
    inputs[f.key] = input;
    const wrap = f.type === 'check'
      ? h('label', { class: 'field check' + (f.wide ? ' wide' : '') }, input, h('span', null, f.label))
      : f.type === 'products'
        ? h('div', { class: 'field' + (f.wide ? ' wide' : '') }, h('span', null, f.label, f.required ? ' *' : ''), input, input._widget, h('small', null, f.hint || 'Pode escolher mais de um. Enter ou vírgula para adicionar; × para remover.'))
        : f.type === 'contacts'
          ? h('div', { class: 'field wide' }, h('span', null, f.label), input, input._widget, h('small', null, f.hint || 'Digite para buscar; Enter ou clique para adicionar; × para remover. Se não existir, dá para cadastrar na hora.'))
        : h('label', { class: 'field' + (f.wide || ['textarea', 'divisions', 'contacts'].includes(f.type) ? ' wide' : '') }, h('span', null, f.label, f.required ? ' *' : ''), input, f.hint ? h('small', null, f.hint) : null);
    form.append(wrap);
  }
  form.append(lists);
  contactSelects.forEach(([s, m]) => {
    const f = fields.find((x) => inputs[x.key] === s);
    fillContacts(s, m, rec[f.key]);
  });
  prospectSelects.forEach((s) => {
    const f = fields.find((x) => inputs[x.key] === s);
    fillProspects(s, rec[f.key]);
  });
  unitSelects.forEach((s) => {
    const f = fields.find((x) => inputs[x.key] === s);
    fillUnits(s, rec[f.key]);
  });

  const read = () => {
    const out = { ...rec };
    for (const f of fields) {
      if (f.type === 'section') continue;
      const el = inputs[f.key];
      let v;
      if (f.type === 'products' && el._entry?.value.trim()) el._entry.dispatchEvent(new Event('blur'));
      if (f.type === 'check') v = el.checked;
      else if (f.type === 'contacts') v = [...el.selectedOptions].map((o) => o.value);
      else if (f.type === 'divisions') v = textToDivisions(el.value);
      else if (['number', 'money', 'rating'].includes(f.type)) v = el.value === '' ? null : Number(el.value);
      else v = el.value.trim();
      out[f.key] = v;
    }
    return out;
  };
  const validate = () => {
    for (const f of fields) {
      if (f.type === 'products' && inputs[f.key]?._entry?.value.trim()) inputs[f.key]._entry.dispatchEvent(new Event('blur'));
      if (f.required && inputs[f.key] && !String(inputs[f.key].value || '').trim()) {
        (inputs[f.key]._entry || inputs[f.key]).focus();
        toast(`Preencha: ${f.label}`, 'err');
        return false;
      }
    }
    return true;
  };
  return { el: form, read, validate, inputs };
}

export function openForm(entity, rec = {}, { title, onSaved, extra } = {}) {
  const isNew = !rec.id;
  const base = isNew ? { ...DEFAULTS[entity], ...rec } : rec;
  const f = buildForm(entity, base);
  const body = h('div', null, f.el, extra ? extra(f) : null);
  const actions = [];
  if (!isNew)
    actions.push({
      label: 'Excluir', kind: 'danger ghost left',
      onClick: async (close) => {
        if (await confirmBox(entity === 'accounts' ? 'Excluir esta conta e TODOS os registros ligados a ela?' : 'Excluir este registro?', 'Excluir')) {
          remove(entity, rec.id);
          clearDraft();
          closeFn();
          toast('Excluído');
        }
      },
    });
  const formTitle = title || `${isNew ? 'Novo' : 'Editar'}: ${ENTITIES[entity].label}`;
  const guard = formGuard(f, body, { kind: 'form', entity, title: formTitle });
  actions.push({ label: 'Cancelar', kind: 'ghost', guarded: true, onClick: (c) => c() });
  let closeFn = null;
  actions.push({
    label: 'Salvar', kind: 'primary',
    onClick: () => {
      if (!f.validate()) return;
      const saved = upsert(entity, f.read());
      guard.done();
      closeFn();
      toast('Salvo');
      onSaved && onSaved(saved);
    },
  });
  closeFn = modal(formTitle, body, { actions, wide: FIELDS[entity].length > 9, guard });
  return f;
}

// ---------- Arrastar para ordenar / mover cartões entre colunas ----------
// Cartões precisam de data-id e draggable. Soltar na metade de cima de um cartão = antes dele; de baixo = depois; no vazio = no fim.
export function makeSortable(col, colKey, onDrop) {
  const clear = () => document.querySelectorAll('.drop-before, .drop-after').forEach((x) => x.classList.remove('drop-before', 'drop-after'));
  const spot = (e) => {
    const card = e.target.closest && e.target.closest('[data-id]');
    if (!card || !col.contains(card)) return null;
    const r = card.getBoundingClientRect();
    return { card, before: e.clientY < r.top + r.height / 2 };
  };
  col.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    col.classList.add('drop-over');
    clear();
    const sp = spot(e);
    if (sp) sp.card.classList.add(sp.before ? 'drop-before' : 'drop-after');
  });
  col.addEventListener('dragleave', (e) => { if (!col.contains(e.relatedTarget)) { col.classList.remove('drop-over'); clear(); } });
  col.addEventListener('drop', (e) => {
    e.preventDefault();
    col.classList.remove('drop-over');
    const sp = spot(e);
    clear();
    const dragId = e.dataTransfer.getData('text/plain');
    const ids = [...col.querySelectorAll('[data-id]')].map((x) => x.dataset.id).filter((id) => id !== dragId);
    let i = sp ? ids.indexOf(sp.card.dataset.id) + (sp.before ? 0 : 1) : ids.length;
    if (i < 0) i = ids.length;
    ids.splice(i, 0, dragId);
    onDrop(dragId, colKey, ids);
  });
}
// Ordem manual: registros sem `order` (novos) ficam no topo; depois os ordenados.
export const manualOrder = (fallback = () => 0) => (a, b) => {
  const oa = a.order == null || a.order === '' ? -Infinity : Number(a.order);
  const ob = b.order == null || b.order === '' ? -Infinity : Number(b.order);
  return oa === ob ? fallback(a, b) : oa - ob;
};
// Grava a nova ordem da coluna (10, 20, 30…) e as mudanças extras do item arrastado.
export function saveOrder(coll, ids, dragId, extra = {}) {
  ids.forEach((id, k) => {
    const rec = store.db[coll].find((r) => r.id === id);
    if (!rec) return;
    const want = (k + 1) * 10;
    const ch = id === dragId ? { ...extra, order: want } : Number(rec.order) !== want ? { order: want } : null;
    if (ch) patch(coll, id, ch);
  });
}

export function section(title, actions, ...content) {
  return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h3', null, title), h('div', { class: 'card-actions' }, actions)), content);
}
export function kpi(label, value, sub, cls = '', onClick) {
  return h('div', { class: 'kpi ' + cls + (onClick ? ' click' : ''), onclick: onClick }, h('div', { class: 'kpi-label' }, label), h('div', { class: 'kpi-value' }, value), sub ? h('div', { class: 'kpi-sub' }, sub) : null);
}
export const btn = (label, onClick, kind = '') => h('button', { class: 'btn ' + kind, onclick: onClick }, label);
export const link = (label, href) => h('a', { href, class: 'link' }, label);
export function copyText(text) {
  navigator.clipboard?.writeText(text).then(() => toast('Copiado para a área de transferência'), () => toast('Não foi possível copiar', 'err'));
}

// Gráficos (Chart.js carregado globalmente)
const charts = new WeakMap();
export function chart(config, height = 220) {
  const canvas = h('canvas');
  const box = h('div', { class: 'chart', style: { height: height + 'px' } }, canvas);
  requestAnimationFrame(() => {
    if (!window.Chart || !canvas.isConnected) return;
    const css = getComputedStyle(document.documentElement);
    window.Chart.defaults.color = css.getPropertyValue('--muted').trim() || '#666';
    window.Chart.defaults.font.family = css.getPropertyValue('--font').trim() || 'system-ui';
    window.Chart.defaults.borderColor = css.getPropertyValue('--line').trim() || '#e5e5e5';
    charts.set(canvas, new window.Chart(canvas, { ...config, options: { responsive: true, maintainAspectRatio: false, ...(config.options || {}) } }));
  });
  return box;
}
