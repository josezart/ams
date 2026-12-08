// Regras de negócio: saúde das contas, prioridades sugeridas, whitespace, metas e métricas.
import { store } from './store.js';
import { FAMILIES, SALES_CATEGORIES, OPEN_PRE, SOLUTION_HINTS, ENUMS } from './schema.js';
import { D, FEE } from './domain.js';
import { today, daysBetween, addDays, maxDate, minDate, weekStart, periodBounds, currentPeriods, inRange, norm, fyOf, fyQuarterOf } from './util.js';

const TIER_BONUS = { 'Estratégica': 15, 'Chave': 8, 'SMB': 0 };
const execRoles = () => ENUMS.contactRole.slice(4, 7); // gerente, diretor, decisor
const CLIENT = ['Cliente ativo', 'Conta global'];
export const isOpenPre = OPEN_PRE;
export const accById = (id) => store.db.accounts.find((a) => a.id === id);
export const accName = (id) => accById(id)?.name || '—';
export function accPath(id) {
  const a = accById(id);
  if (!a) return '—';
  const p = a.parentId && accById(a.parentId);
  return p ? `${p.name} › ${a.name}` : a.name;
}
export const contactName = (id) => store.db.contacts.find((c) => c.id === id)?.name || '';
export const unitName = (id) => store.db.units.find((u) => u.id === id)?.name || '';
export const childrenOf = (id) => store.db.accounts.filter((a) => a.parentId === id);
// Fora da carteira ou extinta (conta que só guarda licenças para reativar/transferir).
export const isGone = (a) => !a || a.status === 'Saiu da carteira' || !!a.defunct;
export const liveChildrenOf = (id) => childrenOf(id).filter((a) => !isGone(a));
export function familyIds(acc) {
  const ids = [acc.id];
  const walk = (pid) => childrenOf(pid).forEach((c) => { ids.push(c.id); walk(c.id); });
  walk(acc.id);
  return ids;
}
export function quarterKey(d = today()) {
  const fe = store.db.settings.fyEndMonth;
  return `FY${fyOf(d, fe)}-T${fyQuarterOf(d, fe)}`;
}
export function shiftQuarter(key, n) {
  let fy = Number(key.slice(2, 6));
  let q = Number(key.slice(-1)) + n;
  while (q > 4) (q -= 4), fy++;
  while (q < 1) (q += 4), fy--;
  return `FY${fy}-T${q}`;
}

export const isClientAcc = (acc) => CLIENT.includes(acc?.status);
// Prospects e clientes inativos só têm cadência quando marcados como "alvo do trimestre".
export function cadenceFor(acc) {
  const c = store.db.settings.cadence;
  if (!isClientAcc(acc)) return acc.target ? (c['Alvo'] || { contact: 30, tech: 0 }) : null;
  return c[acc.tier] || c['SMB'] || { contact: 30, tech: 90 };
}

const cache = new Map();
let cacheStamp = null;
export function accountStats(acc) {
  const stamp = store.db.meta.updatedAt + today();
  if (stamp !== cacheStamp) {
    cache.clear();
    cacheStamp = stamp;
  }
  if (cache.has(acc.id)) return cache.get(acc.id);
  const s = computeStats(acc);
  cache.set(acc.id, s);
  return s;
}

function computeStats(acc) {
  const db = store.db;
  const ref = today();
  const cad = cadenceFor(acc);
  const ids = new Set(familyIds(acc));
  const mine = (r) => ids.has(r.accountId);
  const ints = db.interactions.filter((i) => mine(i) && i.date && i.date <= ref && i.type !== 'Interno');
  const lastContact = maxDate(ints.map((i) => i.date));
  const techs = db.techActivities.filter((t) => mine(t) && t.date && t.date <= ref && t.status === 'Realizada');
  const lastTech = maxDate(techs.map((t) => t.date));
  const contacts = db.contacts.filter((c) => mine(c) && !c.inactive);
  const followUps = db.interactions.filter((i) => mine(i) && i.followUpDate && !i.followUpDone);
  const overdueFU = followUps.filter((i) => i.followUpDate < ref);
  const lic = db.licenses.filter((l) => mine(l) && ['Ativa', 'Não iniciada'].includes(l.status));
  const upcoming = lic.filter((l) => l.renewalDate && l.renewalDate >= ref && l.type !== 'Perpetual').sort((a, b) => (a.renewalDate || '').localeCompare(b.renewalDate));
  const nextExpiry = upcoming[0] || null;
  const pre = db.prospects.filter((p) => mine(p) && OPEN_PRE(p));
  const prePotential = pre.reduce((s, p) => s + (Number(p.potential) || 0), 0);
  const pool = db.trials.filter((p) => mine(p) && p.status === 'Ativa');
  const units = db.units.filter((u) => mine(u));
  const qk = quarterKey(ref);
  const mrp = db.mrp.filter((m) => mine(m));
  const mrpNow = mrp.filter((m) => m.period === qk);
  // Próxima renovação = primeiro MRP ainda Aberto a partir do trimestre atual (ignora Renovado, Renovado parcial e Perdido).
  const mrpNext = mrp.filter((m) => m.period >= qk && (m.status || 'Aberto') === 'Aberto').sort((a, b) => (a.period || '').localeCompare(b.period))[0] || null;
  const mrpNextOpen = mrpNext ? mrp.filter((m) => m.period === mrpNext.period && (m.status || 'Aberto') === 'Aberto').reduce((s, m) => s + (Number(m.value) || 0), 0) : 0;
  const mrpFy = mrp.filter((m) => (m.period || '').slice(0, 6) === qk.slice(0, 6)).reduce((s, m) => s + (Number(m.value) || 0), 0);
  const execDone = db.engagements.filter((e) => mine(e) && e.status === 'Realizada' && e.date >= addDays(ref, -180));
  const execNext = db.engagements.filter((e) => mine(e) && ['Planejada', 'Agendada'].includes(e.status) && e.date >= ref).sort((a, b) => (a.date || '').localeCompare(b.date))[0] || null;
  const sales = db.sales.filter((s) => mine(s));

  const reasons = [];
  let score = 100;
  const isClient = CLIENT.includes(acc.status);
  // Saúde só para clientes; prospects e inativos recebem nível de aquecimento.
  const skip = isGone(acc) || acc.reactive || !isClient;
  const dContact = lastContact ? daysBetween(lastContact, ref) : null;
  const dTech = lastTech ? daysBetween(lastTech, ref) : null;
  const pen = (w, t) => { score -= w; reasons.push({ t, w }); };

  if (!skip) {
    if (dContact === null) pen(30, 'Nenhuma interação registrada');
    else if (dContact > cad.contact * 2) pen(35, `Sem contato há ${dContact} dias (meta: ${cad.contact})`);
    else if (dContact > cad.contact) pen(20, `Contato atrasado: ${dContact} dias (meta: ${cad.contact})`);
    if (isClient) {
      if (dTech === null) pen(15, 'Nenhuma atividade técnica registrada');
      else if (dTech > cad.tech) pen(15, `Sem atividade técnica há ${dTech} dias (meta: ${cad.tech})`);
    }
    if (!contacts.some((c) => c.role === 'Champion')) pen(isClient ? 10 : 5, 'Sem champion mapeado');
    const execContact = contacts.some((c) => execRoles().includes(c.role) && Number(c.engagement || 0) >= 3);
    if (!execContact && !execDone.length) pen(isClient ? 10 : 5, 'Sem relacionamento executivo (contato ≥ 3 ou reunião nos últimos 6 meses)');
    if (acc.tier !== 'SMB' && !units.length && !acc.parentId) pen(10, 'Mapa da conta vazio');
    const openNow = mrpNow.filter((m) => m.status === 'Aberto');
    if (openNow.length) pen(10, `Renovação aberta neste trimestre (MRP ${fmtUsd(openNow.reduce((s, m) => s + (Number(m.value) || 0), 0))})`);
    if (isClient && !pre.length) pen(5, 'Nenhuma iniciativa de pré-pipeline aberta');
    if (overdueFU.length) pen(10, `${overdueFU.length} follow-up(s) vencido(s)`);
  }
  score = Math.max(0, Math.min(100, score));
  const level = skip ? 'na' : score >= 75 ? 'ok' : score >= 50 ? 'warn' : 'risk';

  // Aquecimento (prospects e inativos): relacionamento e sinais de oportunidade
  let heat = null;
  const heatReasons = [];
  if (!isClient && !isGone(acc) && !acc.reactive) {
    let pts = 0;
    const plus = (n, t) => { pts += n; heatReasons.push(t); };
    if (contacts.length >= 3) plus(2, `${contacts.length} contatos mapeados`);
    else if (contacts.length) plus(1, `${contacts.length} contato(s) mapeado(s)`);
    if (contacts.some((c) => ['Champion', ...execRoles()].includes(c.role))) plus(1, 'Champion ou decisor identificado');
    if (dContact !== null && dContact <= 30) plus(2, `Último contato há ${dContact} dias`);
    else if (dContact !== null && dContact <= 90) plus(1, `Último contato há ${dContact} dias`);
    if (pre.length) plus(pre.some((p) => Number(String(p.stage || '').charAt(0)) >= 3) ? 2 : 1, `${pre.length} iniciativa(s) aberta(s)`);
    if (pool.length) plus(1, 'Avaliação em andamento');
    if (acc.status === 'Cliente inativo' && db.licenses.some((l) => mine(l))) plus(1, 'Já foi cliente (histórico de licenças)');
    heat = pts >= 5 ? 'hot' : pts >= 2 ? 'warm' : 'cold';
  }

  const fu = minDate(followUps.map((i) => i.followUpDate));
  const preStep = minDate(pre.map((p) => p.nextStepDate));
  let nextAction = cad ? { date: lastContact ? addDays(lastContact, cad.contact) : ref, label: 'Contato de cadência' } : null;
  if (fu && (!nextAction || fu <= nextAction.date)) nextAction = { date: fu, label: 'Follow-up' };
  if (preStep && (!nextAction || preStep <= nextAction.date)) nextAction = { date: preStep, label: 'Passo do pré-pipeline' };

  return { heat, heatReasons, target: !!acc.target, isClient, reactive: !!acc.reactive, score, level, reasons: reasons.sort((a, b) => b.w - a.w), lastContact, lastTech, dContact, dTech, contacts, followUps, overdueFU, lic, nextExpiry, pre, prePotential, pool, units, mrp, mrpNow, mrpNext, mrpNextOpen, mrpFy, execDone, execNext, sales, nextAction, cad, ids };
}
const fmtUsd = (v) => '$' + Math.round((v || 0) / 1000) + 'k';

export const HEALTH_LABEL = { ok: 'Saudável', warn: 'Atenção', risk: 'Risco', na: '—' };
export const HEAT_LABEL = { hot: 'Quente', warm: 'Morna', cold: 'Fria' };

// ---------- Vendas de capacitação (comissão) ----------
export const REF_OPEN = (r) => !['Validado (pago)', 'Perdido'].includes(r.stage);
// Comissão desta venda para você: manual > tabela por inscrição > faixa por valor; dividida entre os participantes.
export function referralFee(r) {
  const shares = Math.max(1, Number(r.shares) || 1);
  if (r.stage === 'Perdido') return { fee: 0, rule: 'perdida' };
  if (r.feeOverride !== '' && r.feeOverride != null && !isNaN(Number(r.feeOverride))) return { fee: Number(r.feeOverride), rule: 'manual' };
  const value = Number(r.value) || 0;
  const unit = FEE.perUnit[r.type];
  if (unit != null) return { fee: (unit * Math.max(1, Number(r.qty) || 1)) / shares, rule: 'tabela' };
  const tiers = FEE.tiers[r.type];
  if (tiers && value > 0) {
    const t = tiers.find(([max]) => max == null || value <= max);
    if (t) return { fee: t[1] / shares, rule: 'faixa' };
  }
  if (r.value !== '' && r.value != null && value === 0) return { fee: 0, rule: 'gratuito' };
  return { fee: null, rule: 'sem regra' };
}
// Mês de pagamento: mês seguinte ao fim do trimestre fiscal da validação
export function referralPayMonth(r) {
  if (!r.validatedDate) return null;
  const fe = store.db.settings.fyEndMonth;
  const end = periodBounds(`FY${fyOf(r.validatedDate, fe)}-T${fyQuarterOf(r.validatedDate, fe)}`, fe).end;
  return addDays(end, 1).slice(0, 7);
}

// ---------- Profundidade do mapa da conta ----------
const LIGHT_TYPES = ['Departamento', 'Seção / laboratório', 'Planta / site', 'Programa / projeto'];
// Leve = só nome, usuários e líder; Completa = todos os campos. Sem valor → automático pelo tipo.
export function unitDepth(u) {
  if (u.detailLevel) return u.detailLevel;
  return LIGHT_TYPES.includes(u.type) ? 'Leve' : 'Completa';
}
export const isLight = (u) => unitDepth(u) === 'Leve';
// Primeiro valor preenchido subindo pela árvore (para não repetir texto da unidade-mãe).
export function unitInherited(u, key) {
  if (u.type === 'Empresa do grupo / adquirida') return null; // empresas têm contexto próprio
  const units = store.db.units;
  let p = u.parentUnitId && units.find((x) => x.id === u.parentUnitId);
  let guard = 0;
  while (p && guard++ < 8) {
    if (p[key] && String(p[key]).trim()) return { value: p[key], from: p };
    p = p.parentUnitId && units.find((x) => x.id === p.parentUnitId);
  }
  return null;
}
// Gatilhos que justificam aprofundar uma unidade leve.
export function unitTriggers(u) {
  const db = store.db;
  const ref = today();
  const t = [];
  const pre = db.prospects.filter((p) => p.unitId === u.id && OPEN_PRE(p));
  if (pre.length) t.push(`${pre.length} iniciativa(s) aberta(s)`);
  const tech = db.techActivities.filter((x) => x.unitId === u.id && x.date && x.date >= addDays(ref, -180));
  if (tech.length) t.push(`${tech.length} atividade(s) técnica(s) nos últimos 6 meses`);
  const key = db.contacts.filter((c) => c.unitId === u.id && !c.inactive && ['Champion', 'Decisor (Economic Buyer)'].includes(c.role));
  if (key.length) t.push(`${key.map((c) => c.name).join(', ')} (${key.length > 1 ? 'champions/decisores' : key[0].role})`);
  const pool = db.trials.filter((p) => p.unitId === u.id && ['Ativa', 'Solicitada'].includes(p.status));
  if (pool.length) t.push(`${pool.length} avaliação(ões) em andamento`);
  return t;
}

// ---------- Whitespace ----------
export function familiesOf(text) {
  const t = norm(text);
  return FAMILIES.filter((f) => f.kw.some((k) => t.includes(k))).map((f) => f.key);
}
function wsRow(filter, manual = {}) {
  const db = store.db;
  const row = {};
  const mark = (txt, state, rank) => familiesOf(txt).forEach((k) => {
    if (!row[k] || row[k].rank < rank) row[k] = { state, rank };
  });
  db.licenses.filter((l) => filter(l) && ['Ativa', 'Não iniciada'].includes(l.status)).forEach((l) => mark(l.product, l.maintenance === 'Manutenção vencida' ? 'lapsed' : 'owned', l.maintenance === 'Manutenção vencida' ? 4 : 5));
  db.licenses.filter((l) => filter(l) && l.status === 'Expirada').forEach((l) => mark(l.product, 'expired', 1.5));
  db.prospects.filter((p) => filter(p) && OPEN_PRE(p)).forEach((p) => mark(`${p.products || ''} ${p.title}`, 'opp', 3));
  db.trials.filter((p) => filter(p) && ['Ativa', 'Solicitada'].includes(p.status)).forEach((p) => mark(p.products, 'trial', 2));
  FAMILIES.forEach((f) => {
    if ((!row[f.key] || row[f.key].state === 'expired') && manual[f.key]) row[f.key] = { state: manual[f.key], rank: 1, manual: true };
  });
  return row;
}
export function whitespaceRow(acc) {
  const ids = new Set(familyIds(acc));
  return wsRow((r) => ids.has(r.accountId), acc.whitespace || {});
}
export function unitWhitespace(unit) {
  const db = store.db;
  const sub = new Set([unit.id]);
  let grew = true;
  while (grew) {
    grew = false;
    db.units.forEach((u) => { if (u.parentUnitId && sub.has(u.parentUnitId) && !sub.has(u.id)) { sub.add(u.id); grew = true; } });
  }
  return wsRow((r) => r.unitId && sub.has(r.unitId), unit.whitespace || {});
}
export function suggestSolutions(text) {
  const t = norm(text);
  return SOLUTION_HINTS.filter(([kws]) => kws.some((k) => t.includes(norm(k)))).map(([, s]) => s);
}

// ---------- Metas (USD) ----------
export function quotaFor(period) {
  return store.db.quotas.find((q) => q.period === period) || null;
}
export function quotaSummary(period) {
  const db = store.db;
  let q = quotaFor(period);
  if (!q && /^FY\d{4}$/.test(period)) {
    const qs = [1, 2, 3, 4].map((i) => quotaFor(`${period}-T${i}`)).filter(Boolean);
    if (qs.length) q = { period, derived: true, ...['rrTarget', 'rrDone', 'nbTarget', 'nbDone'].reduce((o, k) => ((o[k] = qs.reduce((s, x) => s + (Number(x[k]) || 0), 0)), o), {}) };
  }
  const b = periodBounds(period, db.settings.fyEndMonth);
  const sold = db.sales.filter((s) => inRange(s.date, b));
  const ref = {
    rr: sold.filter((s) => s.type === 'RR').reduce((s, x) => s + (Number(x.value) || 0), 0),
    nb: sold.filter((s) => s.type === 'NB').reduce((s, x) => s + (Number(x.value) || 0), 0),
  };
  const mrp = db.mrp.filter((m) => (/^FY\d{4}$/.test(period) ? (m.period || '').startsWith(period) : m.period === period)).reduce((s, m) => s + (Number(m.value) || 0), 0);
  return { q, ref, mrp };
}

// ---------- Sugestões de prioridade semanal ----------
export function suggestions() {
  const db = store.db;
  const ref = today();
  const ws = weekStart(ref);
  const we = addDays(ws, 6);
  const qk = quarterKey(ref);
  const accs = Object.fromEntries(db.accounts.map((a) => [a.id, a]));
  const active = (a) => a && !isGone(a) && !a.reactive;
  const tb = (a) => TIER_BONUS[a?.tier] || 0;
  const out = [];
  const add = (s) => out.push(s);
  const br = (d) => (d ? d.split('-').reverse().join('/') : '—');

  db.interactions.forEach((i) => {
    const a = accs[i.accountId];
    if (!active(a) || !i.followUpDate || i.followUpDone || i.followUpDate > addDays(we, 3)) return;
    const late = daysBetween(i.followUpDate, ref);
    add({ key: 'fu:' + i.id, title: `Follow-up: ${i.subject || 'interação'}`, accountId: a.id, category: 'Relacionamento', reason: late > 0 ? `Vencido há ${late} dias (${i.type} de ${br(i.date)})` : `Previsto para ${br(i.followUpDate)}`, score: 80 + Math.min(15, Math.max(0, late)) + tb(a), due: i.followUpDate });
  });

  db.prospects.filter(OPEN_PRE).forEach((p) => {
    const a = accs[p.accountId];
    if (!active(a)) return;
    if (p.stage === '6 · Pronto para o Salesforce') {
      add({ key: 'sf:' + p.id, title: `Criar oportunidade no Salesforce: ${p.title}`, accountId: a.id, prospectId: p.id, category: 'Pré-pipeline', reason: `Iniciativa qualificada${p.potential ? ' · potencial ' + fmtUsd(p.potential) : ''}`, score: 88 + tb(a), estMin: 30 });
      return;
    }
    if (p.nextStepDate && p.nextStepDate <= addDays(we, 3)) {
      const late = daysBetween(p.nextStepDate, ref);
      add({ key: 'pre:' + p.id + ':' + p.nextStepDate, title: `${p.nextStep || 'Avançar iniciativa'} · ${p.title}`, accountId: a.id, prospectId: p.id, category: 'Pré-pipeline', reason: `${p.stage}${late > 0 ? ` · passo vencido há ${late} dias` : ` · previsto para ${br(p.nextStepDate)}`}`, score: 76 + Math.min(12, Math.max(0, late)) + tb(a) + Math.min(10, (Number(p.potential) || 0) / 20000), due: p.nextStepDate });
    } else {
      const idle = daysBetween((p.updatedAt || p.createdAt || ref).slice(0, 10), ref);
      if (idle >= 21) add({ key: 'idle:' + p.id, title: `Iniciativa parada: ${p.title}`, accountId: a.id, prospectId: p.id, category: 'Pré-pipeline', reason: `Sem atualização há ${idle} dias · ${p.stage}${p.nextStepDate ? '' : ' · sem data de próximo passo'}`, score: 52 + Math.min(12, idle / 7) + tb(a) });
    }
  });

  db.mrp.forEach((m) => {
    const a = accs[m.accountId];
    if (!active(a) || m.status !== 'Aberto' || !(m.period === qk || m.period === shiftQuarter(qk, 1))) return;
    const end = periodBounds(m.period, db.settings.fyEndMonth).end;
    const d = daysBetween(ref, end);
    add({ key: 'mrp:' + m.id, title: `Renovação ${(m.period || '').replace('FY20', 'FY').replace('-T', ' Q')} · ${a.name}`, accountId: a.id, category: 'Renovação', reason: `MRP ${fmtUsd(m.value)} · trimestre termina em ${d} dias${m.sfOpp ? '' : ' · sem oportunidade registrada'}`, score: 60 + Math.max(0, (120 - d) / 4) + Math.min(15, (Number(m.value) || 0) / 20000) + tb(a), due: end });
  });

  const expGroups = {};
  db.licenses.forEach((l) => {
    const a = accs[l.accountId];
    if (!active(a) || l.type === 'Perpetual' || l.status !== 'Ativa' || !l.renewalDate) return;
    const d = daysBetween(ref, l.renewalDate);
    if (d < 0 || d > 45) return;
    const k = a.id + '|' + l.renewalDate;
    (expGroups[k] = expGroups[k] || { a, date: l.renewalDate, d, items: [] }).items.push(l.product);
  });
  Object.entries(expGroups).forEach(([k, g]) => add({ key: 'exp:' + k, title: `Licenças expiram · ${g.a.name}`, accountId: g.a.id, category: 'Renovação', reason: `${g.items.length} item(ns) em ${g.d} dias: ${g.items.slice(0, 3).join(', ')}${g.items.length > 3 ? '…' : ''}`, score: 62 + (45 - g.d) / 3 + tb(g.a), due: g.date }));

  // Avaliações: em vez de "converter", mostra o próximo passo do roteiro conforme o que já foi registrado.
  db.trials.forEach((p) => {
    const a = accs[p.accountId];
    if (!active(a) || p.status !== 'Ativa' || !p.startDate || p.startDate > ref) return;
    const fam = new Set(familyIds(a));
    const touched = (from) => db.interactions.some((i) => fam.has(i.accountId) && i.date && i.date >= from && i.date <= ref && i.type !== 'Interno')
      || db.techActivities.some((t) => fam.has(t.accountId) && t.date && t.date >= from && t.date <= ref);
    const what = p.products || p.kind || 'avaliação';
    const base = { accountId: a.id, prospectId: p.prospectId, category: 'Pré-pipeline' };
    const ended = p.endDate && p.endDate < ref;
    const total = p.endDate ? Math.max(1, daysBetween(p.startDate, p.endDate)) : 60;
    const elapsed = daysBetween(p.startDate, ref);
    const left = p.endDate ? daysBetween(ref, p.endDate) : null;
    if (ended && !p.outcome) {
      add({ ...base, key: 'trial-res:' + p.id, title: `Registrar resultado da avaliação · ${a.name}`, reason: `${what} terminou há ${-left} dias. Converteu, vira oportunidade mais tarde ou não teve fit (e por quê)?`, score: 70 + tb(a) });
    } else if (ended || p.prospectId) {
      // terminou com resultado, ou já ligada a uma iniciativa: o pré-pipeline conduz
    } else if (!touched(p.startDate)) {
      if (elapsed >= 3) add({ ...base, key: 'trial-use:' + p.id, title: `Confirmar uso da avaliação · ${a.name}`, reason: `${what} desde ${br(p.startDate)} sem contato registrado. O usuário instalou e está usando? Precisa de apoio do time técnico?`, score: 62 + Math.min(15, elapsed / 2) + tb(a) });
    } else if (elapsed >= total / 2) {
      const fb = db.interactions.some((i) => fam.has(i.accountId) && i.date && i.date >= addDays(p.startDate, Math.floor(total / 2) - 7) && i.type !== 'Interno');
      if (!fb) add({ ...base, key: 'trial-fb:' + p.id, title: `Colher feedback técnico da avaliação · ${a.name}`, reason: `${what}${left != null ? ` · termina em ${left} dias` : ''}. O que testou, o que resolveu, o que faltou?`, score: 66 + (left != null && left < 14 ? 10 : 0) + tb(a) });
      else add({ ...base, key: 'trial-hyp:' + p.id, title: `Registrar hipótese de valor (avaliação) · ${a.name}`, reason: `Já houve retorno sobre ${what}. Crie a iniciativa no pré-pipeline a partir do caso de uso e ligue-a à avaliação.`, score: 64 + tb(a) });
    }
  });

  db.engagements.forEach((e) => {
    if (!['Planejada', 'Agendada'].includes(e.status) || !e.date) return;
    const a = accs[e.accountId];
    const d = daysBetween(ref, e.date);
    if (d < -3 || d > 30) return;
    if (e.status === 'Planejada' && !e.dateTbd) add({ key: 'eng-s:' + e.id, title: `Agendar: ${e.title}`, accountId: e.accountId, category: 'Relacionamento', reason: `${e.type} prevista para ${br(e.date)} ainda não agendada`, score: 70 + tb(a) });
    else if (d <= 10) add({ key: 'eng-p:' + e.id, title: `Preparar: ${e.title}`, accountId: e.accountId, category: 'Relacionamento', reason: `${e.type} em ${d} dias${e.objective ? ' · ' + e.objective.slice(0, 80) : ''}`, score: 72 + tb(a), due: e.date });
  });

  const toIds = (v) => (Array.isArray(v) ? v : String(v || '').split(/[,;]\s*/)).filter(Boolean);
  db.accounts.filter(active).forEach((a) => {
    const s = accountStats(a);
    const client = CLIENT.includes(a.status);
    // Prospects e inativos fora do "alvo do trimestre" não geram cobranças de rotina.
    if (!client && !a.target) return;
    if (s.cad && (s.dContact === null || s.dContact > s.cad.contact)) {
      const over = s.dContact === null ? s.cad.contact : s.dContact - s.cad.contact;
      const fam = new Set(familyIds(a));
      const lastInt = db.interactions.filter((i) => fam.has(i.accountId) && i.date && i.type !== 'Interno').sort((x, y) => (y.date || '').localeCompare(x.date || ''))[0];
      const pick = s.contacts.find((c) => c.role === 'Champion') || s.contacts.find((c) => execRoles().includes(c.role)) || (lastInt && s.contacts.find((c) => toIds(lastInt.contactIds).includes(c.id))) || s.contacts[0];
      const who = pick ? ` · falar com ${pick.name}` : '';
      const last = lastInt ? `Último contato há ${s.dContact} dias (${lastInt.subject || lastInt.type})` : 'Nenhum contato registrado';
      add({ key: 'eng:' + a.id, title: `${client ? 'Re-engajar' : 'Próximo toque de prospecção'} · ${a.name}${who}`, accountId: a.id, category: client ? 'Relacionamento' : 'Prospecção', reason: `${last} · cadência ${s.cad.contact} dias${pick ? '' : ' · nenhum contato mapeado'}`, score: 46 + Math.min(25, over / 2) + tb(a) + (client ? 0 : 6) });
    }
    if (a.tier === 'Estratégica' && !a.parentId) {
      const full = s.units.filter((u) => !isLight(u));
      const gap = full.find((u) => !u.challenges) ? { u: full.find((u) => !u.challenges), what: 'desafios' } : full.find((u) => !u.solutions) ? { u: full.find((u) => !u.solutions), what: 'soluções aderentes' } : null;
      const others = full.filter((u) => !u.challenges || !u.solutions).length - (gap ? 1 : 0);
      if (!s.units.length) add({ key: 'map:' + a.id, title: `Mapear estrutura · ${a.name}`, accountId: a.id, category: 'Mapeamento de conta', reason: 'Mapa da conta vazio: comece pelas divisões ou unidades onde há usuários', score: 50 + tb(a) });
      else if (gap) add({ key: 'map:' + a.id + ':' + gap.u.id, title: `Preencher ${gap.what}: ${gap.u.name} · ${a.name}`, accountId: a.id, category: 'Mapeamento de conta', reason: `Unidade de profundidade completa sem ${gap.what}${others > 0 ? ` · mais ${others} unidade(s) com lacunas` : ''}`, score: 50 + tb(a) });
    }
    if (a.tier !== 'SMB') {
      s.units.filter(isLight).map((u) => ({ u, t: unitTriggers(u) })).filter((x) => x.t.length)
        .sort((x, y) => y.t.length - x.t.length).slice(0, 3)
        .forEach(({ u, t }) => add({ key: 'deep:' + u.id, title: `Aprofundar mapa: ${u.name} · ${a.name}`, accountId: a.id, category: 'Mapeamento de conta', reason: `Unidade leve com gatilho: ${t.join(' · ')}. Preencha desafios, soluções e hipótese de valor e mude para “Completa”.`, score: 55 + t.length * 3 + tb(a) }));
    }
    if (client && a.tier !== 'SMB' && s.cad && (s.dTech === null || s.dTech > s.cad.tech)) {
      add({ key: 'tech:' + a.id, title: `Agendar atividade técnica · ${a.name}`, accountId: a.id, category: 'Técnica (com time)', reason: s.dTech === null ? 'Nenhuma atividade técnica registrada' : `Última atividade técnica há ${s.dTech} dias`, score: 42 + tb(a) });
    }
  });

  // Vendas de capacitação: registrar no Salesforce (condição para a comissão) e não deixar esfriar
  (db.referrals || []).forEach((r) => {
    const a = accs[r.accountId];
    if (!a || r.stage === 'Perdido') return;
    const base = { accountId: a.id, category: 'Pré-pipeline' };
    const advanced = ['Proposta enviada', 'Negociação', 'Matrícula confirmada', 'Validado (pago)'].includes(r.stage);
    if (advanced && !r.sfLogged) add({ ...base, key: 'ref-sf:' + r.id, title: `Incluir no Salesforce: ${r.title || r.type} · ${a.name}`, reason: `Opportunity, quote e payment, para a ${D.feeLabel.toLowerCase()} ser reconhecida`, score: 68 + tb(a) });
    if (!REF_OPEN(r)) return;
    const idle = daysBetween((r.updatedAt || r.createdAt || ref).slice(0, 10), ref);
    const late = r.expectedDate && r.expectedDate < ref;
    if (['Proposta enviada', 'Negociação'].includes(r.stage) && (late || idle >= 14))
      add({ ...base, key: 'ref-fu:' + r.id + ':' + (late ? r.expectedDate : Math.floor(idle / 14)), title: `Follow-up: ${r.title || r.type} · ${a.name}`, reason: `${r.stage}${late ? ` · previsão era ${br(r.expectedDate)}` : ` · sem atualização há ${idle} dias`}${r.value ? ' · R$ ' + Number(r.value).toLocaleString('pt-BR') : ''}`, score: 60 + tb(a) });
  });

  const h = db.settings.prospectingHoursWeek || 0;
  if (h) add({ key: `blk:pro:${ws}`, title: `Bloco de prospecção (${h} h na semana)`, category: 'Prospecção', reason: 'Meta semanal — whitespaces, hipóteses e pesquisa de fora para dentro', score: 66, estMin: h * 60 });
  add({ key: `blk:rev:${ws}`, title: 'Revisão semanal (sexta de manhã)', category: 'Planejamento', reason: 'Fecha a semana e escolhe as prioridades da próxima', score: 64, estMin: 45, due: addDays(ws, 4) });

  // Sugestões são só sugestões: nunca viram tarefa sozinhas. Para não se repetirem:
  // 1) "Adiar" / "Não faz sentido agora" vale para a família da sugestão (ex.: todas as lacunas do mapa da mesma conta);
  // 2) some se já existe tarefa criada a partir dela ainda aberta (em qualquer semana) ou concluída nos últimos 30 dias;
  // 3) no máximo 2 sugestões por conta, para a lista não ficar repetindo a mesma conta.
  const dismissed = db.settings.dismissed || {};
  const isDismissed = (k) => !!(k && dismissed[k] && dismissed[k] >= ref);
  const recentDone = addDays(ref, -30);
  const taken = new Set(db.tasks.filter((t) => t.sugKey && (t.status !== 'Feito' || ((t.updatedAt || t.createdAt || '').slice(0, 10) >= recentDone))).map((t) => t.sugKey));
  const takenFam = new Set([...taken].map(sugFamily));
  const perAcc = {};
  return out
    .filter((s) => !isDismissed(s.key) && !isDismissed(sugFamily(s.key)) && !taken.has(s.key) && !takenFam.has(sugFamily(s.key)))
    .sort((a, b) => b.score - a.score)
    .filter((s) => { if (!s.accountId) return true; perAcc[s.accountId] = (perAcc[s.accountId] || 0) + 1; return perAcc[s.accountId] <= 2; })
    .map((s) => ({ ...s, score: Math.round(s.score), family: sugFamily(s.key) }));
}

// ---------- Métricas de período ----------
export function periodMetrics(key) {
  const db = store.db;
  const b = periodBounds(key, db.settings.fyEndMonth);
  const sales = db.sales.filter((s) => inRange(s.date, b));
  const techs = db.techActivities.filter((t) => inRange(t.date, b) && t.status === 'Realizada');
  const ints = db.interactions.filter((i) => inRange(i.date, b) && i.type !== 'Interno');
  const visits = ints.filter((i) => i.type === 'Visita presencial');
  const pre = db.prospects.filter((p) => inRange((p.createdAt || '').slice(0, 10), b));
  const toSf = db.prospects.filter((p) => p.stage === '✓ No Salesforce' && inRange(p.sfAt, b));
  const execs = db.engagements.filter((e) => inRange(e.date, b));
  const tasks = db.tasks.filter((t) => inRange(t.week || t.due, b));
  const done = tasks.filter((t) => t.status === 'Feito');
  return {
    bounds: b,
    nb: sales.filter((s) => s.type === 'NB').reduce((s, x) => s + (Number(x.value) || 0), 0),
    rr: sales.filter((s) => s.type === 'RR').reduce((s, x) => s + (Number(x.value) || 0), 0),
    techCount: techs.length,
    techHours: techs.reduce((s, t) => s + (Number(t.hours) || 0), 0),
    interactions: ints.length,
    visits: visits.length,
    newPre: pre.length,
    toSf: toSf.length,
    toSfValue: toSf.reduce((s, p) => s + (Number(p.potential) || 0), 0),
    execPlanned: execs.length,
    execDone: execs.filter((e) => e.status === 'Realizada').length,
    tasks: tasks.length,
    tasksDone: done.length,
    salesRatio: tasks.length ? Math.round((tasks.filter((t) => SALES_CATEGORIES.includes(t.category)).length / tasks.length) * 100) : null,
  };
}

export function meddicScore(o) {
  const keys = ['m_metrics', 'm_economicBuyer', 'm_decisionCriteria', 'm_decisionProcess', 'm_pain', 'm_champion'];
  return keys.filter((k) => o[k] && String(o[k]).trim()).length;
}

// Qualidade de dados — o que falta preencher
export function dataGaps() {
  const db = store.db;
  const gaps = [];
  db.accounts.filter((a) => !isGone(a) && !a.reactive).forEach((a) => {
    const miss = [];
    const isGroup = db.accounts.some((x) => x.parentId === a.id);
    if (!a.vendorNo && a.status !== 'Prospect' && !isGroup) miss.push(D.vendorNo);
    if (!a.city && !a.parentId && !isGroup) miss.push('cidade');
    if ((a.lat == null || a.lat === '') && !a.parentId && !isGroup) miss.push('localização no mapa');
    if (!db.contacts.some((c) => c.accountId === a.id)) miss.push('contatos');
    if (a.tier !== 'SMB' && !a.parentId && !db.units.some((u) => u.accountId === a.id)) miss.push('mapa da conta');
    if (miss.length) gaps.push({ account: a, miss });
  });
  const notLogged = db.interactions.filter((i) => !i.sfLogged && i.type !== 'Interno' && i.date && i.date >= addDays(today(), -30)).length;
  return { gaps, notLogged };
}
export { currentPeriods };

// Família da sugestão: a chave sem o último trecho variável (unidade, janela de dias),
// para que dispensar ou criar a tarefa valha também para as variações da mesma sugestão.
export function sugFamily(key) {
  const k = String(key || '');
  if (/^(map|ref-fu):/.test(k)) return k.split(':').slice(0, 2).join(':');
  return k;
}
