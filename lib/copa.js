// Lógica de la Copa Navideña del Sabor: reglas, votos y puntajes.
// Todo se guarda en Redis (Upstash). El servidor nunca manda a los celulares
// quién cocinó cada plato ni a quién votó cada persona.

const PTS = [5, 3, 1];
const AWARDS = ['gran', 'a', 'j'];
const PHASES = ['inscripcion', 'votacion', 'cerrada'];

const K = {
  cfg: 'copa:cfg',
  dishes: 'copa:dishes',
  next: 'copa:next',
  votes: 'copa:votes',
  pin: 'copa:pin',
  ver: 'copa:ver',
  photo: id => 'copa:photo:' + id,
  tb: r => 'copa:tb:' + r,
};
const DEF_CFG = { phase: 'inscripcion', tb: null, tbRound: 0, tbWin: {}, revealed: {} };

export const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .trim().toLowerCase().replace(/\s+/g, ' ');
const J = s => { if (s == null) return null; if (typeof s === 'object') return s; try { return JSON.parse(s) } catch { return null } };
const str = (v, max) => String(v ?? '').trim().slice(0, max);
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

class Err extends Error { constructor(code, msg) { super(msg); this.code = code } }
const bad = msg => { throw new Err(400, msg) };

export function score(dishes, votes) {
  const r = {};
  dishes.filter(d => !d.exh).forEach(d => r[d.id] = { d, a: 0, j: 0 });
  let ta = 0, tj = 0, na = 0, nj = 0;
  for (const v of votes) {
    if (!Array.isArray(v.picks)) continue;
    v.jury === 'a' ? na++ : nj++;
    v.picks.forEach((id, i) => {
      if (!r[id]) return;
      if (v.jury === 'a') { r[id].a += PTS[i]; ta += PTS[i] } else { r[id].j += PTS[i]; tj += PTS[i] }
    });
  }
  // Cada jurado reparte el 100 % de sus puntos; los dos pesan 50 % sin importar cuántos voten.
  const rows = Object.values(r).map(x => {
    const sa = ta ? x.a / ta : 0, sj = tj ? x.j / tj : 0;
    return { ...x, sa, sj, tot: ta && tj ? (sa + sj) / 2 : (ta ? sa : sj) };
  }).sort((x, y) => y.tot - x.tot || (y.a + y.j) - (x.a + x.j) || x.d.num - y.d.num);
  return { rows, na, nj };
}
const leaders = (rows, k) => {
  const m = Math.max(0, ...rows.map(r => r[k]));
  return m > 0 ? rows.filter(r => Math.abs(r[k] - m) < 1e-9).map(r => r.d.id) : [];
};
export function tbScore(tb, tbv) {
  const c = {}; tb.finalists.forEach(id => c[id] = { a: 0, j: 0 });
  let na = 0, nj = 0;
  for (const v of tbv) { if (!c[v.pick]) continue; if (v.jury === 'a') { c[v.pick].a++; na++ } else { c[v.pick].j++; nj++ } }
  const rows = tb.finalists.map(id => {
    const x = c[id]; let tot;
    if (tb.award === 'a') tot = x.a; else if (tb.award === 'j') tot = x.j;
    else { const sa = na ? x.a / na : 0, sj = nj ? x.j / nj : 0; tot = na && nj ? (sa + sj) / 2 : (na ? sa : sj) }
    return { id, ...x, tot };
  });
  return { rows, na, nj };
}

export function makeHandler(redis, env = {}) {
  // Upstash sin deserialización devuelve hgetall como lista plana [campo, valor, campo, valor…].
  const hall = async key => {
    const r = await redis.hgetall(key);
    if (!r) return {};
    if (Array.isArray(r)) { const o = {}; for (let i = 0; i + 1 < r.length; i += 2) o[r[i]] = r[i + 1]; return o }
    return r;
  };
  const cfg = async () => ({ ...DEF_CFG, ...(J(await redis.get(K.cfg)) || {}) });
  const setCfg = c => redis.set(K.cfg, JSON.stringify(c));
  const dishes = async () => Object.values(await hall(K.dishes)).map(J).filter(Boolean).sort((a, b) => a.num - b.num);
  const hlist = async key => Object.entries(await hall(key)).map(([k, v]) => ({ key: k, ...(J(v) || {}) }));
  const votes = () => hlist(K.votes);
  const tbVotes = c => c.tb ? hlist(K.tb(c.tbRound)) : [];

  function winners(c, rows) {
    const o = {};
    for (const k of AWARDS) o[k] = c.tbWin[k] || leaders(rows, k === 'gran' ? 'tot' : k);
    return o;
  }
  const bump = () => redis.incr(K.ver);
  const pub = d => ({ id: d.id, num: d.num, name: d.name, desc: d.desc, exh: !!d.exh, photo: !!d.photo });

  async function publicState() {
    const [c, ds, vs] = await Promise.all([cfg(), dishes(), votes()]);
    const s = score(ds, vs);
    const out = {
      phase: c.tb ? 'desempate' : c.phase,
      dishes: ds.map(pub),
      counts: { na: s.na, nj: s.nj },
      tb: null, awards: {},
    };
    if (c.tb) { const tv = await tbVotes(c); out.tb = { award: c.tb.award, finalists: c.tb.finalists, round: c.tbRound, n: tv.length } }
    if (c.phase === 'cerrada' && !c.tb) {
      const w = winners(c, s.rows);
      for (const k of AWARDS) {
        if (!c.revealed[k]) { out.awards[k] = null; continue }
        out.awards[k] = w[k].map(id => ds.find(d => d.id === id)).filter(Boolean)
          .map(d => ({ ...pub(d), cooks: d.cooks, shared: w[k].length > 1 }));
      }
    }
    return out;
  }

  async function addDish(b) {
    const c = await cfg();
    if (c.phase !== 'inscripcion' || c.tb) bad('La inscripción está cerrada.');
    const name = str(b.name, 60), desc = str(b.desc, 160);
    const cooks = (Array.isArray(b.cooks) ? b.cooks : []).map(x => str(x, 40)).filter(Boolean).slice(0, 2);
    if (!name) bad('Falta el nombre del plato.');
    if (!cooks.length) bad('Falta quién lo cocinó.');
    let photo = null;
    if (b.photo) {
      if (typeof b.photo !== 'string' || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(b.photo)) bad('La foto no es válida.');
      if (b.photo.length > 700000) bad('La foto es muy pesada.');
      photo = b.photo;
    }
    const id = rid();
    const num = Number(await redis.incr(K.next));
    const d = { id, num, name, desc, cooks, exh: !!b.exh, photo: !!photo, t: Date.now() };
    if (photo) await redis.set(K.photo(id), photo);
    await redis.hset(K.dishes, { [id]: JSON.stringify(d) });
    await bump();
    return { num, name, exh: d.exh };
  }

  async function mine(b) {
    const n = norm(b.name); if (!n) bad('Escribí tu nombre.');
    const [c, ds] = await Promise.all([cfg(), dishes()]);
    const voted = c.tb ? !!(await redis.hget(K.tb(c.tbRound), n)) : !!(await redis.hget(K.votes, n));
    return { own: ds.filter(d => d.cooks.some(x => norm(x) === n)).map(d => d.id), voted };
  }

  async function vote(b) {
    const name = str(b.name, 40), n = norm(name);
    if (!n) bad('Escribí tu nombre.');
    if (b.jury !== 'a' && b.jury !== 'j') bad('Elegí tu jurado.');
    const [c, ds] = await Promise.all([cfg(), dishes()]);
    const own = id => { const d = ds.find(x => x.id === id); return d && d.cooks.some(x => norm(x) === n) };
    const picks = Array.isArray(b.picks) ? b.picks.map(String) : [];
    if (new Set(picks).size !== picks.length) bad('Elegiste el mismo plato dos veces.');
    if (c.tb) {
      if (c.tb.award !== 'gran' && c.tb.award !== b.jury) bad('Este desempate lo vota solo el otro jurado.');
      if (picks.length !== 1 || !c.tb.finalists.includes(picks[0])) bad('Elegí un plato finalista.');
      if (own(picks[0])) bad('No podés votar tu propio plato.');
      const ok = await redis.hsetnx(K.tb(c.tbRound), n, JSON.stringify({ voter: name, jury: b.jury, pick: picks[0], t: Date.now() }));
      if (!ok) bad(name + ' ya votó en este desempate.');
      await bump();
      return { ok: true };
    }
    if (c.phase !== 'votacion') bad('La votación no está abierta.');
    const elig = ds.filter(d => !d.exh && !d.cooks.some(x => norm(x) === n));
    const need = Math.min(3, elig.length);
    if (picks.length !== need) bad('Tenés que elegir ' + need + ' platos.');
    for (const p of picks) {
      const d = ds.find(x => x.id === p);
      if (!d || d.exh) bad('Ese plato no compite.');
      if (own(p)) bad('No podés votar tu propio plato.');
    }
    const ok = await redis.hsetnx(K.votes, n, JSON.stringify({ voter: name, jury: b.jury, picks, t: Date.now() }));
    if (!ok) bad(name + ' ya votó. Cada persona vota una sola vez.');
    await bump();
    return { ok: true };
  }

  async function admin(b) {
    const stored = env.ADMIN_PIN || await redis.get(K.pin);
    const pin = str(b.pin, 20);
    if (!stored) {
      if (b.op !== 'login') throw new Err(401, 'Entrá primero al panel.');
      if (pin.length < 4) bad('La clave debe tener al menos 4 caracteres.');
      await redis.setnx(K.pin, pin);
      const now = await redis.get(K.pin);
      if (String(now) !== pin) throw new Err(401, 'Clave incorrecta.');
      return { ok: true, created: true };
    }
    if (pin !== String(stored)) throw new Err(401, 'Clave incorrecta.');
    const c = await cfg();
    if (!['login', 'results', 'export'].includes(b.op)) await bump();
    switch (b.op) {
      case 'login': return { ok: true };
      case 'results': {
        const [ds, vs] = await Promise.all([dishes(), votes()]);
        const s = score(ds, vs), w = winners(c, s.rows);
        const ties = AWARDS.filter(k => w[k].length > 1 && !c.tbWin[k]);
        let tb = null;
        if (c.tb) { const tv = await tbVotes(c); const t = tbScore(c.tb, tv); tb = { ...c.tb, round: c.tbRound, n: tv.length, na: t.na, nj: t.nj } }
        return {
          phase: c.tb ? 'desempate' : c.phase,
          rows: s.rows.map(r => ({ id: r.d.id, num: r.d.num, name: r.d.name, cooks: r.d.cooks, a: r.a, j: r.j, tot: r.tot })),
          exh: ds.filter(d => d.exh).map(d => ({ id: d.id, num: d.num, name: d.name, cooks: d.cooks })),
          voters: vs.map(v => ({ key: v.key, voter: v.voter, jury: v.jury })).sort((x, y) => x.voter.localeCompare(y.voter, 'es')),
          na: s.na, nj: s.nj,
          winners: c.phase === 'cerrada' ? w : null,
          ties: c.phase === 'cerrada' ? ties : [],
          revealed: c.revealed, tb,
        };
      }
      case 'phase': {
        if (c.tb) bad('Primero cerrá o cancelá el desempate.');
        if (!PHASES.includes(b.phase)) bad('Etapa inválida.');
        if (b.phase === 'votacion' && !(await dishes()).some(d => !d.exh)) bad('Primero inscribí al menos un plato que compita.');
        if (b.phase !== 'cerrada') { c.revealed = {}; c.tbWin = {} }
        c.phase = b.phase; await setCfg(c); return { ok: true };
      }
      case 'delDish': {
        const id = str(b.id, 40);
        await redis.hdel(K.dishes, id); await redis.del(K.photo(id));
        c.tbWin = {}; await setCfg(c); return { ok: true };
      }
      case 'delVote': {
        await redis.hdel(K.votes, str(b.key, 60));
        c.tbWin = {}; await setCfg(c); return { ok: true };
      }
      case 'reveal': {
        if (!AWARDS.includes(b.award)) bad('Premio inválido.');
        c.revealed[b.award] = b.on === false ? 0 : 1; await setCfg(c); return { ok: true };
      }
      case 'startTb': {
        if (c.phase !== 'cerrada' || c.tb) bad('No se puede desempatar ahora.');
        if (!AWARDS.includes(b.award)) bad('Premio inválido.');
        const s = score(await dishes(), await votes()); const w = winners(c, s.rows);
        if (w[b.award].length < 2) bad('Ese premio no está empatado.');
        c.tbRound = (c.tbRound || 0) + 1;
        c.tb = { award: b.award, finalists: w[b.award] };
        c.revealed[b.award] = 0;
        await setCfg(c); return { ok: true };
      }
      case 'cancelTb': { c.tb = null; await setCfg(c); return { ok: true } }
      case 'closeTb': {
        if (!c.tb) bad('No hay desempate abierto.');
        const t = tbScore(c.tb, await tbVotes(c));
        const m = Math.max(0, ...t.rows.map(r => r.tot));
        const top = m > 0 ? t.rows.filter(r => Math.abs(r.tot - m) < 1e-9).map(r => r.id) : c.tb.finalists;
        const k = c.tb.award;
        if (top.length > 1 && b.resolve !== 'shared' && b.resolve !== 'again') return { status: 'tied', top };
        if (top.length > 1 && b.resolve === 'again') {
          c.tbRound++; c.tb = { award: k, finalists: top }; await setCfg(c); return { status: 'again' };
        }
        c.tbWin[k] = top; c.revealed[k] = 0; c.tb = null; await setCfg(c);
        return { status: 'done', top };
      }
      case 'export': {
        const [ds, vs] = await Promise.all([dishes(), votes()]);
        return { cfg: c, dishes: ds, votes: vs, exportedAt: new Date().toISOString() };
      }
      case 'reset': {
        if (str(b.confirm, 20).toUpperCase() !== 'BORRAR') bad('Escribí BORRAR para confirmar.');
        const ds = await dishes();
        const keys = [K.dishes, K.next, K.votes, K.cfg, ...ds.map(d => K.photo(d.id))];
        for (let r = 0; r <= (c.tbRound || 0); r++) keys.push(K.tb(r));
        await redis.del(...keys);
        return { ok: true };
      }
      default: bad('Acción desconocida.');
    }
  }

  const send = (res, code, obj) => {
    res.statusCode = code;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(obj));
  };

  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://x');
      const a = url.searchParams.get('a') || '';
      if (req.method === 'GET' && a === 'state') {
        const v = String((await redis.get(K.ver)) ?? '0');
        if (url.searchParams.get('v') === v) return send(res, 200, { same: true, v });
        return send(res, 200, { ...(await publicState()), v });
      }
      if (req.method === 'GET' && a === 'photo') {
        const d = await redis.get(K.photo(str(url.searchParams.get('id'), 40)));
        const m = d && /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(d);
        if (!m) return send(res, 404, { error: 'Sin foto' });
        res.statusCode = 200;
        res.setHeader('Content-Type', m[1]);
        res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
        return res.end(Buffer.from(m[2], 'base64'));
      }
      if (req.method !== 'POST') return send(res, 405, { error: 'Método no permitido' });
      let b = req.body;
      if (b === undefined) { let raw = ''; for await (const ch of req) raw += ch; b = raw }
      if (typeof b === 'string') b = J(b);
      b = b && typeof b === 'object' ? b : {};
      const fn = { dish: addDish, mine, vote, admin }[a];
      if (!fn) return send(res, 404, { error: 'No encontrado' });
      return send(res, 200, await fn(b));
    } catch (e) {
      if (e instanceof Err) return send(res, e.code, { error: e.message });
      console.error(e);
      return send(res, 500, { error: 'Error del servidor. Revisá que la base de datos esté conectada.' });
    }
  };
}
