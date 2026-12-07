// Vendas de capacitação: pipeline próprio, com comissão calculada pela tabela do pacote de configuração.
import { store, patch } from '../store.js';
import { h, section, openForm, btn, kpi, badge, table } from '../ui.js';
import { accName, unitName, quarterKey, referralFee, referralPayMonth, REF_OPEN } from '../engine.js';
import { ENUMS } from '../schema.js';
import { today, fmt, periodBounds, monthLabel } from '../util.js';
import { setParam } from '../main.js';
import { D } from '../domain.js';

const brl = (v) => (v == null || v === '' || isNaN(Number(v)) ? '—' : 'R$ ' + Math.round(Number(v)).toLocaleString('pt-BR'));
const STAGE_CLS = { 'Oportunidade identificada': 'info', 'Proposta enviada': 'info', 'Negociação': 'warn', 'Matrícula confirmada': 'accent', 'Validado (pago)': 'ok', 'Perdido': 'risk' };
const feeCell = (r) => {
  const { fee, rule } = referralFee(r);
  if (fee == null) return h('span', { class: 'muted', title: 'Sem regra na tabela: informe a comissão manualmente' }, 'informar');
  return h('span', { title: { manual: 'valor manual', tabela: 'tabela por inscrição', faixa: 'faixa por valor', gratuito: 'gratuito não conta', perdida: 'venda perdida' }[rule] }, brl(fee), Number(r.shares) > 1 ? h('small', { class: 'muted' }, ` (÷${r.shares})`) : null);
};

export function referralCols(showAccount = true) {
  const stages = ENUMS.referralStage.filter((s) => s !== 'Perdido');
  return [
    showAccount ? { label: 'Conta', sort: (r) => accName(r.accountId), render: (r) => h('div', null, h('b', null, accName(r.accountId)), r.unitId ? h('small', { class: 'block muted' }, unitName(r.unitId)) : null) } : null,
    { label: 'Venda', sort: (r) => r.title || '', render: (r) => h('div', null, h('b', null, r.title || '—'), h('small', { class: 'block muted' }, [r.type, Number(r.qty) > 1 ? `${r.qty} inscrições` : null].filter(Boolean).join(' · '))) },
    { label: 'Valor', cls: 'num', sort: (r) => Number(r.value) || 0, render: (r) => brl(r.value) },
    { label: 'Estágio', sort: (r) => ENUMS.referralStage.indexOf(r.stage), render: (r) => {
      const i = stages.indexOf(r.stage);
      return h('div', null, badge(r.stage || '—', STAGE_CLS[r.stage] || ''),
        i >= 0 && i < stages.length - 1 ? h('button', { class: 'btn tiny ghost', title: 'Avançar estágio', onclick: (e) => { e.stopPropagation(); const nx = stages[i + 1]; patch('referrals', r.id, { stage: nx, ...(nx === 'Validado (pago)' && !r.validatedDate ? { validatedDate: today() } : {}) }); } }, '→') : null);
    } },
    { label: 'Previsão', sort: (r) => r.expectedDate || '', render: (r) => (r.expectedDate ? fmt.date(r.expectedDate) : '—') },
    { label: 'Salesforce', render: (r) => (r.sfLogged ? badge('✓', 'ok') : REF_OPEN(r) && r.stage === 'Oportunidade identificada' ? h('span', { class: 'muted' }, '—') : badge('pendente', 'warn')) },
    { label: D.feeLabel, cls: 'num', sort: (r) => referralFee(r).fee || 0, render: feeCell },
    { label: 'Pagamento', sort: (r) => referralPayMonth(r) || '', render: (r) => (r.feePaid ? badge('recebido', 'ok') : referralPayMonth(r) ? h('span', null, monthLabel(referralPayMonth(r))) : '—') },
  ].filter(Boolean);
}

export function referralsTab(params) {
  const db = store.db;
  const all = db.referrals || [];
  const qk = quarterKey();
  const qb = periodBounds(qk, db.settings.fyEndMonth);
  const open = all.filter(REF_OPEN);
  const sum = (arr, f) => arr.reduce((s, r) => s + (Number(f(r)) || 0), 0);
  const valQ = all.filter((r) => r.stage === 'Validado (pago)' && r.validatedDate && r.validatedDate >= qb.start && r.validatedDate <= qb.end);
  const toReceive = all.filter((r) => r.stage === 'Validado (pago)' && !r.feePaid);
  const noSf = all.filter((r) => !r.sfLogged && ['Proposta enviada', 'Negociação', 'Matrícula confirmada', 'Validado (pago)'].includes(r.stage));
  const noRule = open.filter((r) => referralFee(r).fee == null);
  const view = params.rv || 'open';
  const rows = view === 'all' ? all : view === 'done' ? all.filter((r) => !REF_OPEN(r)) : open;
  return h('div', null,
    h('div', { class: 'kpis' },
      kpi('Pipeline aberto', brl(sum(open, (r) => r.value)), `${open.length} venda(s)`),
      kpi(`${D.feeLabel} potencial`, brl(sum(open, (r) => referralFee(r).fee)), noRule.length ? `${noRule.length} sem valor definido` : 'vendas abertas', noRule.length ? 'warn' : ''),
      kpi(`Validado no ${qk.replace('FY20', 'FY').replace('-T', ' Q')}`, brl(sum(valQ, (r) => referralFee(r).fee)), `${valQ.length} venda(s) · pago em ${monthLabel(referralPayMonth({ validatedDate: qb.end }))}`, valQ.length ? 'ok' : ''),
      kpi('A receber', brl(sum(toReceive, (r) => referralFee(r).fee)), `${toReceive.length} validada(s) sem pagamento marcado`),
      kpi('Pendentes no Salesforce', noSf.length, 'condição para a comissão', noSf.length ? 'warn' : ''),
    ),
    D.feeNote ? h('div', { class: 'alert info small' }, D.feeNote) : null,
    h('div', { class: 'filters' },
      h('select', { onchange: (e) => setParam('rv', e.target.value) }, [['open', 'Abertas'], ['done', 'Validadas e perdidas'], ['all', 'Todas']].map(([k, l]) => h('option', { value: k, selected: k === view }, l)))),
    section(`${D.refSection} (${rows.length})`, btn('＋ ' + D.refAdd, () => openForm('referrals', {}), 'small primary'),
      table(rows, referralCols(true), { onRow: (r) => openForm('referrals', r), search: true, empty: 'Nenhuma venda registrada.', sort: { key: 'Previsão', dir: 1 } })),
  );
}

export function accountReferrals(acc, ids) {
  const rows = (store.db.referrals || []).filter((r) => ids.has(r.accountId));
  return section(D.refSection, btn('＋ ' + D.refAdd, () => openForm('referrals', { accountId: acc.id }), 'small'),
    table(rows, referralCols(ids.size > 1), { onRow: (r) => openForm('referrals', r), empty: 'Nenhuma venda registrada para esta conta.' }));
}
