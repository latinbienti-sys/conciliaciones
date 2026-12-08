/**
 * Conciliacion bancaria (Cloudflare Worker + D1). Tablero "Conciliaciones" del portal Latinbien.
 *
 * - Se entra desde el portal (pase firmado en /sso, como Cobranza); el rol sale de src/config.js.
 * - Libro interno y estados de cuenta se cargan en lote (Excel/CSV leido en el navegador) o a mano.
 * - Conciliacion automatica (referencia+monto, luego monto+fecha unico) y manual; casilla "verificado"
 *   para partidas que no tienen con quien cruzar.
 * - Nada se escribe en Odoo.
 *
 * Variables: SESION_HORAS. Secretos: SESION_SECRETO (32+ caracteres).
 * Solo en local (.dev.vars): DEV_EMAIL permite entrar con /sso?dev=1 sin portal.
 */
import { bancoClave, refNorm, leerFecha, leerMonto, conciliar, fijarBancos, claveDeNombre, BANCOS } from '../public/normalizar.js';
import { PORTAL, PORTAL_PUBLICA, TABLERO_ID, rolDe } from './config.js';

const COOKIE = 'lb_conc';
const enc = new TextEncoder();
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const deB64url = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));

class Falla extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });

// ------------------------------------------------------------------ acceso (desde el portal)
async function claveHmac(env) {
  if (!env.SESION_SECRETO || env.SESION_SECRETO.length < 32) throw new Falla('Falta configurar SESION_SECRETO', 500);
  return crypto.subtle.importKey('raw', enc.encode(env.SESION_SECRETO), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}
// SameSite=Lax: la entrada llega redirigida desde el portal (otro sitio); con Strict la cookie no viajaria.
async function crearCookie(env, email) {
  const horas = Number(env.SESION_HORAS) || 12;
  const datos = b64url(enc.encode(JSON.stringify({ e: email, x: Date.now() + horas * 3600e3 })));
  const firma = b64url(await crypto.subtle.sign('HMAC', await claveHmac(env), enc.encode(datos)));
  return `${COOKIE}=${datos}.${firma}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${horas * 3600}`;
}
async function leerSesion(env, request) {
  const m = (request.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!m) return null;
  const [datos, firma] = m[1].split('.');
  if (!datos || !firma) return null;
  try {
    if (!(await crypto.subtle.verify('HMAC', await claveHmac(env), deB64url(firma), enc.encode(datos)))) return null;
    const s = JSON.parse(new TextDecoder().decode(deB64url(datos)));
    if (!s.x || s.x < Date.now()) return null;
    const rol = rolDe(s.e); // si se le quita el rol en config.js, pierde acceso de inmediato
    return rol ? { email: s.e, nombre: s.e.split('@')[0], rol } : null;
  } catch (e) { return null; }
}

/** Pase del portal: firmado con su llave privada (ECDSA), dura 60 s y es solo para este tablero. */
async function paseDelPortal(t) {
  try {
    const [datos, firma] = String(t || '').split('.');
    if (!datos || !firma) return null;
    const k = await crypto.subtle.importKey('jwk', PORTAL_PUBLICA, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    if (!(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k, deB64url(firma), enc.encode(datos)))) return null;
    const p = JSON.parse(new TextDecoder().decode(deB64url(datos)));
    const e = String(p.e || '').toLowerCase();
    return p.a === TABLERO_ID && p.x > Date.now() && p.x - Date.now() <= 120e3 && rolDe(e) ? e : null;
  } catch (e) { return null; }
}

const PUEDE = { consulta: 0, operador: 1, admin: 2 };
const exigir = (u, rol) => { if (PUEDE[u.rol] < PUEDE[rol]) throw new Falla('No tienes permiso para esto', 403); };
const bitacora = (env, u, accion, detalle) => env.DB.prepare('INSERT INTO bitacora (at, usuario, accion, detalle) VALUES (?, ?, ?, ?)')
  .bind(Date.now(), u, accion, detalle ? JSON.stringify(detalle).slice(0, 1000) : null).run();

// ------------------------------------------------------------------ empresas
async function guardarEmpresa(env, u, b) {
  exigir(u, 'admin');
  const nombre = String(b.nombre || '').trim().slice(0, 120);
  if (!nombre) throw new Falla('Falta el nombre');
  if (b.id) await env.DB.prepare('UPDATE empresas SET nombre = ?, activa = ? WHERE id = ?').bind(nombre, b.activa === false ? 0 : 1, Number(b.id)).run();
  else await env.DB.prepare('INSERT INTO empresas (nombre) VALUES (?)').bind(nombre).run();
  await bitacora(env, u.email, 'empresa', { id: b.id, nombre });
  return json({ ok: true });
}

async function empresaValida(env, id) {
  const e = await env.DB.prepare('SELECT id FROM empresas WHERE id = ? AND activa = 1').bind(Number(id)).first();
  if (!e) throw new Falla('Empresa no valida');
  return e.id;
}

// ------------------------------------------------------------------ cargas
const MAX_FILAS = 20000;

/** Normaliza una partida que viene del navegador (no se confia en lo que manda). */
function limpiarPartida(p, tipo, bancoLote) {
  const fecha = leerFecha(p.fecha);
  const monto = leerMonto(p.monto);
  if (!fecha || monto === null || monto === 0) return null;
  const referencia = String(p.referencia ?? '').trim().slice(0, 80);
  const base = { fecha, referencia, ref_norm: refNorm(referencia), monto };
  if (tipo === 'libro') {
    const banco = String(p.banco ?? '').trim().slice(0, 60);
    const nombre = String(p.nombre ?? '').trim().slice(0, 120);
    return { ...base, nombre, banco, banco_clave: bancoClave(banco),
      huella: [fecha, base.ref_norm, monto.toFixed(2), nombre.toLowerCase(), bancoClave(banco)].join('|') };
  }
  const descripcion = String(p.descripcion ?? '').trim().slice(0, 200);
  return { ...base, descripcion, banco_clave: bancoLote,
    huella: [bancoLote, fecha, base.ref_norm, monto.toFixed(2), descripcion.toLowerCase()].join('|') };
}

async function cargar(env, u, b) {
  exigir(u, 'operador');
  const empresa = await empresaValida(env, b.empresa_id);
  const tipo = b.tipo === 'banco' ? 'banco' : 'libro';
  const bancoLote = tipo === 'banco' ? bancoClave(b.banco) : '';
  if (tipo === 'banco' && !bancoLote) throw new Falla('Indica de que banco es el estado de cuenta');
  if (!Array.isArray(b.filas) || !b.filas.length) throw new Falla('No hay filas para cargar');
  if (b.filas.length > MAX_FILAS) throw new Falla(`Maximo ${MAX_FILAS} filas por carga`);

  // La huella identifica la fila; el numero de aparicion permite filas iguales dentro del mismo archivo
  // (dos comisiones identicas el mismo dia) sin que volver a subir el archivo las duplique.
  const vistas = new Map();
  const partidas = [];
  let invalidas = 0;
  for (const p of b.filas) {
    const x = limpiarPartida(p, tipo, bancoLote);
    if (!x) { invalidas++; continue; }
    const k = vistas.get(x.huella) || 0;
    vistas.set(x.huella, k + 1);
    if (k) x.huella += '#' + k;
    partidas.push(x);
  }
  if (!partidas.length) throw new Falla('Ninguna fila tiene fecha y monto validos');

  const ahora = Date.now();
  const lote = await env.DB.prepare('INSERT INTO lotes (empresa_id, tipo, banco, archivo, filas, usuario, at) VALUES (?, ?, ?, ?, 0, ?, ?) RETURNING id')
    .bind(empresa, tipo, bancoLote || null, String(b.archivo || '').slice(0, 150), u.email, ahora).first('id');

  const st = tipo === 'libro'
    ? env.DB.prepare('INSERT OR IGNORE INTO libro (empresa_id, lote_id, fecha, referencia, ref_norm, monto, nombre, banco, banco_clave, huella, usuario, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    : env.DB.prepare('INSERT OR IGNORE INTO banco_mov (empresa_id, lote_id, banco_clave, fecha, referencia, ref_norm, descripcion, monto, huella) VALUES (?,?,?,?,?,?,?,?,?)');
  let nuevas = 0;
  for (let i = 0; i < partidas.length; i += 200) {
    const res = await env.DB.batch(partidas.slice(i, i + 200).map(p => tipo === 'libro'
      ? st.bind(empresa, lote, p.fecha, p.referencia, p.ref_norm, p.monto, p.nombre, p.banco, p.banco_clave, p.huella, u.email, ahora)
      : st.bind(empresa, lote, p.banco_clave, p.fecha, p.referencia, p.ref_norm, p.descripcion, p.monto, p.huella)));
    nuevas += res.reduce((s, r) => s + (r.meta.changes || 0), 0);
  }
  const repetidas = partidas.length - nuevas;
  if (nuevas) await env.DB.prepare('UPDATE lotes SET filas = ?, repetidas = ? WHERE id = ?').bind(nuevas, repetidas, lote).run();
  else await env.DB.prepare('DELETE FROM lotes WHERE id = ?').bind(lote).run();
  await bitacora(env, u.email, 'cargar', { empresa, tipo, banco: bancoLote, archivo: b.archivo, nuevas, repetidas, invalidas });
  return json({ ok: true, lote: nuevas ? lote : null, nuevas, repetidas, invalidas });
}

async function anularLote(env, u, id) {
  exigir(u, 'operador');
  const l = await env.DB.prepare('SELECT * FROM lotes WHERE id = ?').bind(id).first();
  if (!l) throw new Falla('Lote no encontrado', 404);
  const tabla = l.tipo === 'libro' ? 'libro' : 'banco_mov';
  const col = l.tipo === 'libro' ? 'libro_id' : 'banco_id';
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM cruces WHERE ${col} IN (SELECT id FROM ${tabla} WHERE lote_id = ?)`).bind(id),
    env.DB.prepare(`DELETE FROM verificaciones WHERE tipo = ? AND item_id IN (SELECT id FROM ${tabla} WHERE lote_id = ?)`).bind(l.tipo, id),
    env.DB.prepare(`DELETE FROM ${tabla} WHERE lote_id = ?`).bind(id),
    env.DB.prepare('DELETE FROM lotes WHERE id = ?').bind(id),
  ]);
  await bitacora(env, u.email, 'anular_lote', { id, tipo: l.tipo, archivo: l.archivo, filas: l.filas });
  return json({ ok: true });
}

async function partidaManual(env, u, b) {
  exigir(u, 'operador');
  const empresa = await empresaValida(env, b.empresa_id);
  const p = limpiarPartida(b, 'libro');
  if (!p) throw new Falla('Fecha y monto son obligatorios');
  p.huella += '|m' + Date.now();
  await env.DB.prepare('INSERT INTO libro (empresa_id, lote_id, fecha, referencia, ref_norm, monto, nombre, banco, banco_clave, huella, usuario, at) VALUES (?,NULL,?,?,?,?,?,?,?,?,?,?)')
    .bind(empresa, p.fecha, p.referencia, p.ref_norm, p.monto, p.nombre, p.banco, p.banco_clave, p.huella, u.email, Date.now()).run();
  await bitacora(env, u.email, 'partida_manual', { empresa, ...p, huella: undefined });
  return json({ ok: true });
}

async function borrarPartidaManual(env, u, id) {
  exigir(u, 'operador');
  const r = await env.DB.prepare('SELECT l.*, c.id cruce FROM libro l LEFT JOIN cruces c ON c.libro_id = l.id WHERE l.id = ?').bind(id).first();
  if (!r) throw new Falla('No existe', 404);
  if (r.lote_id) throw new Falla('Esta partida vino de una carga: anula el lote completo');
  if (r.cruce) throw new Falla('Primero deshaz la conciliacion');
  await env.DB.batch([
    env.DB.prepare("DELETE FROM verificaciones WHERE tipo = 'libro' AND item_id = ?").bind(id),
    env.DB.prepare('DELETE FROM libro WHERE id = ?').bind(id),
  ]);
  await bitacora(env, u.email, 'borrar_partida', { id, fecha: r.fecha, monto: r.monto, referencia: r.referencia });
  return json({ ok: true });
}

// ------------------------------------------------------------------ conciliacion
function filtros(q) {
  const desde = leerFecha(q.get('desde')) || '2000-01-01';
  const hasta = leerFecha(q.get('hasta')) || '2999-12-31';
  return { desde, hasta, banco: q.get('banco') ? bancoClave(q.get('banco')) : '' };
}

async function estado(env, u, q) {
  const empresa = await empresaValida(env, q.get('empresa_id'));
  const { desde, hasta, banco } = filtros(q);
  const fb = banco ? ' AND x.banco_clave = ?' : '';
  const args = banco ? [empresa, desde, hasta, banco] : [empresa, desde, hasta];
  const [libro, mov] = await Promise.all([
    env.DB.prepare(`SELECT x.id, x.fecha, x.referencia, x.monto, x.nombre, x.banco, x.banco_clave, x.lote_id, x.usuario,
        c.id cruce_id, c.metodo, c.usuario cruce_usuario, b.id par_id, b.fecha par_fecha, b.referencia par_ref, b.descripcion par_desc, b.monto par_monto,
        v.nota v_nota, v.usuario v_usuario, v.at v_at
      FROM libro x LEFT JOIN cruces c ON c.libro_id = x.id LEFT JOIN banco_mov b ON b.id = c.banco_id
      LEFT JOIN verificaciones v ON v.tipo = 'libro' AND v.item_id = x.id
      WHERE x.empresa_id = ? AND x.fecha BETWEEN ? AND ?${fb} ORDER BY x.fecha, x.id LIMIT 10000`).bind(...args).all(),
    env.DB.prepare(`SELECT x.id, x.fecha, x.referencia, x.monto, x.descripcion, x.banco_clave, x.lote_id,
        c.id cruce_id, c.metodo, c.usuario cruce_usuario, l.id par_id, l.fecha par_fecha, l.referencia par_ref, l.nombre par_nombre, l.monto par_monto,
        v.nota v_nota, v.usuario v_usuario, v.at v_at
      FROM banco_mov x LEFT JOIN cruces c ON c.banco_id = x.id LEFT JOIN libro l ON l.id = c.libro_id
      LEFT JOIN verificaciones v ON v.tipo = 'banco' AND v.item_id = x.id
      WHERE x.empresa_id = ? AND x.fecha BETWEEN ? AND ?${fb} ORDER BY x.fecha, x.id LIMIT 10000`).bind(...args).all(),
  ]);
  return json({ desde, hasta, banco, libro: libro.results, banco_mov: mov.results });
}

async function conciliarAuto(env, u, b) {
  exigir(u, 'operador');
  const empresa = await empresaValida(env, b.empresa_id);
  const desde = leerFecha(b.desde) || '2000-01-01', hasta = leerFecha(b.hasta) || '2999-12-31';
  const banco = b.banco ? bancoClave(b.banco) : '';
  const fb = banco ? ' AND banco_clave = ?' : '';
  // Del banco se buscan 31 dias antes y despues: un cobro del 30 puede acreditarse el 2 del mes siguiente.
  const corr = (f, d) => new Date(Date.parse(f) + d * 86400e3).toISOString().slice(0, 10);
  const [lib, mov] = await Promise.all([
    env.DB.prepare(`SELECT id, fecha, ref_norm ref, monto, banco_clave banco FROM libro WHERE empresa_id = ? AND fecha BETWEEN ? AND ?${fb}
      AND id NOT IN (SELECT libro_id FROM cruces)`).bind(...[empresa, desde, hasta, banco].filter(x => x !== '')).all(),
    env.DB.prepare(`SELECT id, fecha, ref_norm ref, monto, banco_clave banco FROM banco_mov WHERE empresa_id = ? AND fecha BETWEEN ? AND ?${fb}
      AND id NOT IN (SELECT banco_id FROM cruces)`).bind(...[empresa, corr(desde, -31), corr(hasta, 31), banco].filter(x => x !== '')).all(),
  ]);
  const pares = conciliar(lib.results, mov.results);
  const ahora = Date.now();
  for (let i = 0; i < pares.length; i += 100) {
    const lote = pares.slice(i, i + 100);
    await env.DB.batch([
      ...lote.map(p => env.DB.prepare('INSERT OR IGNORE INTO cruces (empresa_id, libro_id, banco_id, metodo, usuario, at) VALUES (?,?,?,?,?,?)')
        .bind(empresa, p.libro, p.banco, p.metodo, u.email, ahora)),
      ...lote.map(p => env.DB.prepare("DELETE FROM verificaciones WHERE (tipo = 'libro' AND item_id = ?) OR (tipo = 'banco' AND item_id = ?)").bind(p.libro, p.banco)),
    ]);
  }
  const porMetodo = pares.reduce((a, p) => (a[p.metodo] = (a[p.metodo] || 0) + 1, a), {});
  await bitacora(env, u.email, 'conciliar_auto', { empresa, desde, hasta, banco, total: pares.length, ...porMetodo });
  return json({ ok: true, total: pares.length, por_metodo: porMetodo });
}

async function cruceManual(env, u, b) {
  exigir(u, 'operador');
  const l = await env.DB.prepare('SELECT id, empresa_id FROM libro WHERE id = ? AND id NOT IN (SELECT libro_id FROM cruces)').bind(Number(b.libro_id)).first();
  const m = await env.DB.prepare('SELECT id, empresa_id FROM banco_mov WHERE id = ? AND id NOT IN (SELECT banco_id FROM cruces)').bind(Number(b.banco_id)).first();
  if (!l || !m) throw new Falla('Alguna de las dos partidas ya no esta pendiente. Actualiza la pantalla.');
  if (l.empresa_id !== m.empresa_id) throw new Falla('Las partidas son de empresas distintas');
  await env.DB.batch([
    env.DB.prepare('INSERT INTO cruces (empresa_id, libro_id, banco_id, metodo, usuario, at) VALUES (?,?,?,?,?,?)').bind(l.empresa_id, l.id, m.id, 'manual', u.email, Date.now()),
    env.DB.prepare("DELETE FROM verificaciones WHERE (tipo = 'libro' AND item_id = ?) OR (tipo = 'banco' AND item_id = ?)").bind(l.id, m.id),
  ]);
  await bitacora(env, u.email, 'cruce_manual', { libro: l.id, banco: m.id, nota: b.nota });
  return json({ ok: true });
}

async function deshacerCruce(env, u, id) {
  exigir(u, 'operador');
  const c = await env.DB.prepare('SELECT * FROM cruces WHERE id = ?').bind(id).first();
  if (!c) throw new Falla('No existe', 404);
  await env.DB.prepare('DELETE FROM cruces WHERE id = ?').bind(id).run();
  await bitacora(env, u.email, 'deshacer_cruce', c);
  return json({ ok: true });
}

async function verificar(env, u, b) {
  exigir(u, 'operador');
  const tipo = b.tipo === 'banco' ? 'banco' : 'libro';
  const tabla = tipo === 'libro' ? 'libro' : 'banco_mov';
  const p = await env.DB.prepare(`SELECT id, empresa_id FROM ${tabla} WHERE id = ?`).bind(Number(b.id)).first();
  if (!p) throw new Falla('No existe', 404);
  if (b.marcado) {
    await env.DB.prepare('INSERT INTO verificaciones (tipo, item_id, empresa_id, nota, usuario, at) VALUES (?,?,?,?,?,?) ON CONFLICT(tipo, item_id) DO UPDATE SET nota = excluded.nota, usuario = excluded.usuario, at = excluded.at')
      .bind(tipo, p.id, p.empresa_id, String(b.nota || '').slice(0, 300), u.email, Date.now()).run();
  } else {
    await env.DB.prepare('DELETE FROM verificaciones WHERE tipo = ? AND item_id = ?').bind(tipo, p.id).run();
  }
  await bitacora(env, u.email, b.marcado ? 'verificar' : 'quitar_verificado', { tipo, id: p.id, nota: b.nota });
  return json({ ok: true });
}

// ------------------------------------------------------------------ bancos
const leerBancos = async env => (await env.DB.prepare('SELECT clave, nombre, moneda, palabras, activo, orden FROM bancos ORDER BY orden, nombre').all()).results;

async function guardarBanco(env, u, b) {
  exigir(u, 'admin');
  const nombre = String(b.nombre || '').trim().slice(0, 60);
  if (!nombre) throw new Falla('Falta el nombre del banco');
  const moneda = String(b.moneda || 'Bs').trim().slice(0, 8) || 'Bs';
  const palabras = String(b.palabras || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean).slice(0, 15).join(',');
  const activo = b.activo === false || b.activo === 0 || b.activo === '0' ? 0 : 1;
  let clave = String(b.clave || '');
  if (clave) {
    const r = await env.DB.prepare('UPDATE bancos SET nombre = ?, moneda = ?, palabras = ?, activo = ? WHERE clave = ?').bind(nombre, moneda, palabras, activo, clave).run();
    if (!r.meta.changes) throw new Falla('Ese banco no existe', 404);
  } else {
    clave = claveDeNombre(nombre);
    if (!clave) throw new Falla('El nombre debe tener letras o numeros');
    if (await env.DB.prepare('SELECT 1 FROM bancos WHERE clave = ?').bind(clave).first()) throw new Falla('Ya existe un banco con ese nombre: editalo en la lista');
    const orden = (await env.DB.prepare('SELECT COALESCE(MAX(orden), 0) + 1 o FROM bancos').first('o'));
    // Siempre se reconoce por su propio nombre ademas de las palabras indicadas
    const todas = [...new Set([nombre.toLowerCase(), ...palabras.split(',')].filter(Boolean))].join(',');
    await env.DB.prepare('INSERT INTO bancos (clave, nombre, moneda, palabras, activo, orden) VALUES (?,?,?,?,?,?)').bind(clave, nombre, moneda, todas, activo, orden).run();
  }
  // Registro interno ya cargado: si el texto de su columna Banco ahora se reconoce, se le asigna este banco.
  fijarBancos(await leerBancos(env));
  const distintos = (await env.DB.prepare("SELECT DISTINCT banco, banco_clave FROM libro WHERE banco <> ''").all()).results;
  const cambios = distintos.map(d => ({ banco: d.banco, nueva: bancoClave(d.banco), vieja: d.banco_clave })).filter(d => d.nueva !== d.vieja);
  for (let i = 0; i < cambios.length; i += 100) {
    await env.DB.batch(cambios.slice(i, i + 100).map(c => env.DB.prepare('UPDATE libro SET banco_clave = ? WHERE banco = ? AND banco_clave = ?').bind(c.nueva, c.banco, c.vieja)));
  }
  await bitacora(env, u.email, b.clave ? 'editar_banco' : 'crear_banco', { clave, nombre, moneda, palabras, activo, registro_reasignado: cambios.length });
  return json({ ok: true, clave, registro_reasignado: cambios.length });
}

// ------------------------------------------------------------------ router
async function api(request, env, url) {
  const ruta = url.pathname.replace(/^\/api\//, '');
  const metodo = request.method;
  const body = metodo === 'POST' ? await request.json().catch(() => ({})) : {};
  // Los POST solo se aceptan desde la propia pagina (defensa extra ademas de SameSite=Lax).
  if (metodo !== 'GET') {
    const origen = request.headers.get('Origin');
    if (origen !== url.origin) throw new Falla('Origen no permitido', 403);
  }

  const u = await leerSesion(env, request);
  if (ruta === 'yo') return json({ usuario: u, portal: PORTAL });
  if (!u) throw new Falla('Tu sesion termino. Entra de nuevo desde el portal.', 401);
  fijarBancos(await leerBancos(env)); // la lista de bancos vive en la base (pestaña Bancos)

  if (ruta === 'bancos' && metodo === 'GET') return json(BANCOS);
  if (ruta === 'bancos' && metodo === 'POST') return guardarBanco(env, u, body);

  if (ruta === 'empresas' && metodo === 'GET') return json((await env.DB.prepare('SELECT * FROM empresas ORDER BY id').all()).results);
  if (ruta === 'empresas' && metodo === 'POST') return guardarEmpresa(env, u, body);
  if (ruta === 'cargar' && metodo === 'POST') return cargar(env, u, body);
  if (ruta === 'lotes' && metodo === 'GET') {
    const e = await empresaValida(env, url.searchParams.get('empresa_id'));
    return json((await env.DB.prepare('SELECT * FROM lotes WHERE empresa_id = ? ORDER BY id DESC LIMIT 200').bind(e).all()).results);
  }
  let m;
  if ((m = ruta.match(/^lotes\/(\d+)\/anular$/)) && metodo === 'POST') return anularLote(env, u, Number(m[1]));
  if (ruta === 'libro' && metodo === 'POST') return partidaManual(env, u, body);
  if ((m = ruta.match(/^libro\/(\d+)\/borrar$/)) && metodo === 'POST') return borrarPartidaManual(env, u, Number(m[1]));
  if (ruta === 'estado' && metodo === 'GET') return estado(env, u, url.searchParams);
  if (ruta === 'conciliar' && metodo === 'POST') return conciliarAuto(env, u, body);
  if (ruta === 'cruce' && metodo === 'POST') return cruceManual(env, u, body);
  if ((m = ruta.match(/^cruce\/(\d+)\/deshacer$/)) && metodo === 'POST') return deshacerCruce(env, u, Number(m[1]));
  if (ruta === 'verificar' && metodo === 'POST') return verificar(env, u, body);
  if (ruta === 'bitacora' && metodo === 'GET') { exigir(u, 'admin'); return json((await env.DB.prepare('SELECT * FROM bitacora ORDER BY id DESC LIMIT 300').all()).results); }
  throw new Falla('Ruta no encontrada', 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try { return await api(request, env, url); }
      catch (e) {
        if (!(e instanceof Falla)) console.error(e);
        return json({ error: e instanceof Falla ? e.message : 'Error interno: ' + String(e.message || e).slice(0, 200) }, e.status || 500);
      }
    }
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { 'Content-Type': 'text/plain' } });
    if (url.pathname === '/sso') {
      const local = ['127.0.0.1', 'localhost'].includes(url.hostname);
      const email = env.DEV_EMAIL && local && url.searchParams.get('dev') === '1' ? env.DEV_EMAIL : await paseDelPortal(url.searchParams.get('t'));
      if (!email || !rolDe(email)) return Response.redirect(PORTAL + '/', 302);
      await bitacora(env, email, 'entrar');
      return new Response(null, { status: 302, headers: { Location: '/', 'Set-Cookie': await crearCookie(env, email) } });
    }
    if (url.pathname === '/salir') return new Response(null, { status: 302, headers: { Location: PORTAL + '/', 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` } });
    // Sin sesion no se sirve ni la pagina: se vuelve al portal.
    if (!(await leerSesion(env, request))) return Response.redirect(PORTAL + '/', 302);
    const r = await env.ASSETS.fetch(request);
    const h = new Headers(r.headers);
    h.set('X-Frame-Options', 'DENY');
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Referrer-Policy', 'same-origin');
    h.set('X-Robots-Tag', 'noindex, nofollow');
    return new Response(r.body, { status: r.status, headers: h });
  },
};
